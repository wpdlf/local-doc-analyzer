import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { launchElectron, sendDropPath, openAndFlushSession, cleanupDir } from './helpers';
import type { LaunchResult } from './helpers';

/**
 * E2E — 인용을 누르면 원문 뷰어가 **인용한 쪽의 맨 위**에 선다.
 *
 * 왜 유닛 테스트로 부족한가: PdfViewer-jump.test.tsx 는 happy-dom 이라 레이아웃이 없다. 쪽이
 * 그려져 슬롯이 자라는 것, ResizeObserver 가 그것을 알리는 것, instant 스크롤이 진행 중이던
 * smooth 스크롤을 대신하는 것, 브라우저의 스크롤 앵커링은 전부 가짜로 흉내 냈거나 아예 없고,
 * 실제 Chromium 에서만 확인된다.
 *
 * 이 결함은 뷰어를 **처음 여는** 점프에서 났다(v1.13.0): 대상 쪽이 그려지자마자 스크롤을 한 번
 * 걸었는데, 처음 화면에 걸쳐 있던 위쪽 쪽들이 그 뒤에 그려지며 대상을 아래로 밀어냈다. 머리말은
 * "12 / 16" 인데 화면은 몇 쪽 앞에 서 있었다(24쪽 문서 · 20쪽 인용: 6회 중 6회, 여섯 쪽 앞).
 *
 * AI 백엔드 없이 돌린다 — 요약은 저장된 세션에 직접 심는다(인용 버튼은 요약 본문의 `[p.N]` 에서
 * 만들어지므로 모델이 필요 없다). 인용 클릭 → 뷰어 → pdfjs 렌더의 실배선은 그대로 탄다.
 */

const PAGES = 16;
const FAR = 12; // 처음 화면에서 먼 쪽 — 스크롤이 가는 동안 위쪽 쪽들이 그려진다
const NEAR = 2; // 맨 위에서 가까운 쪽

async function makePdf(marker: string, pages: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([595, 842]);
    for (let line = 0; line < 20; line++) {
      page.drawText(
        `${marker} - page ${i + 1} line ${line + 1}. Sample text for the citation jump end-to-end test, `
        + 'long enough for the parser to keep the page.',
        { x: 40, y: 800 - line * 30, size: 10, font, maxWidth: 520 },
      );
    }
  }
  return Buffer.from(await doc.save());
}

const SEED = { provider: 'claude', uiLanguage: 'ko', summaryLanguage: 'ko', theme: 'light', persistSessions: true };

/**
 * 인용 두 개가 든 요약이 복원된 문서 화면까지 간다. 호출한 쪽이 앱과 임시 폴더를 닫는다.
 * `viewerZoom` 을 주면 그 배율이 저장된 프로필로 연다(뷰어 배율은 localStorage 에 남는다).
 */
async function openSummarizedDoc(userDataDir: string, docsDir: string, viewerZoom?: number): Promise<LaunchResult> {
  const pathA = join(docsDir, 'jump.pdf');
  const pathFlush = join(docsDir, 'flush.pdf');
  const bufA = await makePdf('JUMP', PAGES);
  const bufFlush = await makePdf('FLUSH', 1);
  writeFileSync(pathA, bufA);
  writeFileSync(pathFlush, bufFlush);

  // ── 1차 기동: 문서를 열어 세션을 디스크에 남긴다 ──
  let docHash: string;
  const r1 = await launchElectron(userDataDir, SEED);
  try {
    await expect(r1.page.getByText('문서를 여기에 드래그하거나')).toBeVisible({ timeout: 15000 });
    const entry = await openAndFlushSession(r1, {
      userDataDir, fixture: pathA, header: `jump.pdf (${PAGES}p)`, flushPath: pathFlush, flushBuf: bufFlush,
    });
    docHash = entry.docHash;
    if (viewerZoom !== undefined) {
      await r1.page.evaluate((zoom) => localStorage.setItem('pdfViewerZoom', String(zoom)), viewerZoom);
    }
  } finally {
    await r1.app.close().catch(() => { /* 이미 종료 */ });
  }

  // ── 세션에 요약을 심는다 ──
  const sessionFile = join(userDataDir, 'sessions', docHash, 'session.json');
  const session = JSON.parse(readFileSync(sessionFile, 'utf-8')) as Record<string, unknown>;
  session.summaries = {
    full: { content: `## 점검\n\n- 먼 쪽의 내용 [p.${FAR}]\n- 가까운 쪽의 내용 [p.${NEAR}]\n`, model: 'e2e', provider: 'claude' },
  };
  session.summaryType = 'full';
  writeFileSync(sessionFile, JSON.stringify(session), 'utf-8');

  // ── 2차 기동: 같은 문서를 다시 열면 요약이 복원된다 ──
  const r2 = await launchElectron(userDataDir);
  try {
    await expect(r2.page.getByText('문서를 여기에 드래그하거나')).toBeVisible({ timeout: 15000 });
    await sendDropPath(r2.app, pathA, bufA.toString('base64'));
    await expect(citation(r2.page, FAR)).toBeVisible({ timeout: 60000 });
    return r2;
  } catch (err) {
    await r2.app.close().catch(() => { /* 이미 종료 */ });
    throw err;
  }
}

const citation = (page: Page, pageNum: number) =>
  page.locator('button').filter({ hasText: new RegExp(`^\\[p\\.${pageNum}\\]$`) }).first();

/** 그 쪽 슬롯의 윗변이 스크롤 영역의 윗변에서 얼마나 떨어져 있는가(px). 아직 안 그려졌으면 null. */
const offsetOf = (page: Page, pageNum: number) => page.evaluate((n) => {
  const scroller = document.querySelector('[data-testid="pdfviewer-scroll"]');
  const slot = scroller?.querySelector(`[data-page-index="${n - 1}"]`);
  if (!scroller || !slot || !slot.querySelector('canvas')) return null;
  return Math.round(slot.getBoundingClientRect().top - scroller.getBoundingClientRect().top);
}, pageNum);

/** 그 쪽에 지금 그려져 있는 canvas 의 폭(px). 안 그려졌으면 null. */
const paintedWidth = (page: Page, pageNum: number) => page.evaluate(
  (n) => document.querySelector<HTMLCanvasElement>(`[data-testid="pdfviewer-scroll"] [data-page-index="${n - 1}"] canvas`)?.width ?? null,
  pageNum,
);

async function expectAtTop(page: Page, pageNum: number): Promise<void> {
  await expect.poll(async () => {
    const offset = await offsetOf(page, pageNum);
    return offset !== null && Math.abs(offset) <= 1;
  }, { timeout: 30000 }).toBe(true);
}

test(`인용 점프 — 뷰어를 처음 열 때 인용한 쪽(${FAR}/${PAGES})의 맨 위에 선다`, async () => {
  // 콜드 Electron 2회 기동 + 16쪽 파싱.
  test.setTimeout(120000);
  const userDataDir = mkdtempSync(join(tmpdir(), 'doc-analyzer-jump-'));
  const docsDir = mkdtempSync(join(tmpdir(), 'doc-analyzer-jump-docs-'));
  try {
    const r = await openSummarizedDoc(userDataDir, docsDir);
    try {
      await citation(r.page, FAR).click();

      // 대상 쪽이 맨 위에 선다. 고치기 전에는 몇 쪽 앞에서 멈춰 이 값이 수천 px 였다.
      await expectAtTop(r.page, FAR);

      // 바로 위쪽 쪽은 도착한 **뒤에** 그려진다(뷰포트 위 한 화면 분이 렌더 범위다). 그 쪽이 자라도
      // 대상은 밀리지 않아야 한다 — 한 번 맞았다가 다시 어긋나는 경우까지 잡는다.
      await expect.poll(() => paintedWidth(r.page, FAR - 1), { timeout: 30000 }).not.toBeNull();
      const settled = await offsetOf(r.page, FAR);
      expect(settled).not.toBeNull();
      expect(Math.abs(settled!)).toBeLessThanOrEqual(1);

      expect(r.pageErrors, `렌더러 에러: ${r.pageErrors.map((e) => e.message).join('; ')}`).toHaveLength(0);
    } finally {
      await r.app.close().catch(() => { /* 이미 종료 */ });
    }
  } finally {
    cleanupDir(userDataDir);
    cleanupDir(docsDir);
  }
});

// 뷰어의 폭이 바뀌면 모든 쪽이 placeholder 로 돌아갔다가 새 크기로 다시 그려진다. 그동안에도 인용한
// 쪽을 붙들고 있어야 한다. 붙들기만으로는 모자랐다: 쪽이 다시 그려지는 동안 브라우저의 스크롤 앵커링이
// scrollTop 을 스스로 옮기는데, 대상의 위치는 그대로라 "닿을 자리가 바뀌었는가" 로는 잡히지 않는다.
// 그래서 붙드는 동안에는 앵커링을 끈다(PdfViewer 의 hold).
//
// 배율 150% 로 연다 — 이 구성에서 앵커링을 켜 둔 빌드는 좁히기 · 넓히기, 대상 2 · 3 · 5쪽의 여섯 경우가
// 전부 실패했고(좁히면 대상이 558~1,674px 아래에 섰다), 끄면 여섯 경우 전부 통과했다. 100% 에서는
// 앵커링이 켜져 있어도 통과해 이 테스트가 아무것도 가르지 못한다.
//
// 창 크기가 아니라 패널 구분선을 키보드로 움직인다 — 창 관리자가 없는 CI(xvfb)에서도 같은 경로를 탄다.
test(`인용 점프 — 그 뒤 뷰어 폭이 바뀌어도 인용한 쪽(${NEAR}/${PAGES})의 맨 위에 선다`, async () => {
  test.setTimeout(120000);
  const userDataDir = mkdtempSync(join(tmpdir(), 'doc-analyzer-jump-'));
  const docsDir = mkdtempSync(join(tmpdir(), 'doc-analyzer-jump-docs-'));
  try {
    const r = await openSummarizedDoc(userDataDir, docsDir, 1.5);
    try {
      await citation(r.page, NEAR).click();
      await expectAtTop(r.page, NEAR);
      const widthBefore = await paintedWidth(r.page, NEAR);
      expect(widthBefore).not.toBeNull();

      // 구분선에 포커스를 두고 Home — 뷰어 몫을 최소(20%)로. 포커스가 뷰어 밖이라 "사용자가 뷰어를
      // 직접 움직였다" 로 치지 않는다.
      const separator = r.page.locator('[role="separator"][aria-orientation="vertical"]');
      await separator.focus();
      await r.page.keyboard.press('Home');

      // 대상과 그 위 · 아래 쪽이 **새 폭으로** 다시 그려질 때까지.
      for (const n of [NEAR - 1, NEAR, NEAR + 1]) {
        await expect.poll(async () => {
          const width = await paintedWidth(r.page, n);
          return width !== null && width !== widthBefore;
        }, { timeout: 30000 }).toBe(true);
      }

      const settled = await offsetOf(r.page, NEAR);
      expect(settled).not.toBeNull();
      expect(Math.abs(settled!)).toBeLessThanOrEqual(1);

      expect(r.pageErrors, `렌더러 에러: ${r.pageErrors.map((e) => e.message).join('; ')}`).toHaveLength(0);
    } finally {
      await r.app.close().catch(() => { /* 이미 종료 */ });
    }
  } finally {
    cleanupDir(userDataDir);
    cleanupDir(docsDir);
  }
});

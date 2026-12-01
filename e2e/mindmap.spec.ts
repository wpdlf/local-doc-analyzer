import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { requireOllama } from './ollama-gate';
import { launchElectron, sendDropPath, openAndFlushSession, cleanupDir } from './helpers';

// 요약 마인드맵 E2E 스모크 (로컬 전용: 실제 Ollama 필요).
// 실 문서 로드 → 실 Ollama 요약 → 텍스트/마인드맵 토글 → 마인드맵 렌더 확인 → (있으면)
// 페이지 배지 클릭 → 원문 뷰어 오픈 → 텍스트 복귀. 실제 모델 출력 위에서 렌더/토글/점프가
// 크래시 없이 동작하는지 검증(결정적 단위·컴포넌트 테스트의 실런타임 보완재).
// CI/Ollama 부재 시 자동 skip.

async function makePdf(marker: string, pages = 3): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([595, 842]);
    for (let line = 0; line < 20; line++) {
      page.drawText(
        `${marker} — page ${i + 1} line ${line + 1}. This document explains ${marker} concepts `
        + 'with enough extractable text for the summarizer to produce a structured markdown outline.',
        { x: 40, y: 800 - line * 30, size: 10, font, maxWidth: 520 },
      );
    }
  }
  return Buffer.from(await doc.save());
}

test('요약 마인드맵 — 실 요약 → 텍스트/마인드맵 토글 → 렌더·점프 (로컬 전용)', async () => {
  await requireOllama('exaone3.5');
  test.setTimeout(300000);

  const userDataDir = mkdtempSync(join(tmpdir(), 'doc-analyzer-mm-'));
  const docsDir = mkdtempSync(join(tmpdir(), 'doc-analyzer-mm-docs-'));
  writeFileSync(join(userDataDir, 'settings.json'), JSON.stringify({
    provider: 'ollama', model: 'exaone3.5:latest', ollamaBaseUrl: 'http://localhost:11434',
    uiLanguage: 'ko', theme: 'light', persistSessions: true, enableAnswerVerification: false,
  }), 'utf-8');
  const pathA = join(docsDir, 'gateway.pdf');
  const bufA = await makePdf('API Gateway');
  writeFileSync(pathA, bufA);

  const app = await electron.launch({
    args: ['.'],
    env: { ...process.env, DOC_ANALYZER_USER_DATA: userDataDir },
  });
  const page = await app.firstWindow();
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));

  const sendDrop = (p: string, b64: string) => app.evaluate(({ BrowserWindow }, arg) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const buf = Buffer.from(arg.b64, 'base64');
    win.webContents.send('file:dropped', {
      path: arg.p, name: arg.p.split(/[\\/]/).pop(),
      data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    });
  }, { p, b64 });

  try {
    await expect(page.getByText('문서를 여기에 드래그하거나')).toBeVisible({ timeout: 15000 });

    // 문서 로드 → 요약 시작 → 요약 완료(QaChat 입력창 등장)
    await sendDrop(pathA, bufA.toString('base64'));
    await expect(page.getByText(/gateway\.pdf \(3p\)/)).toBeVisible({ timeout: 60000 });
    await page.getByRole('button', { name: '📝 요약 시작' }).click();
    await expect(page.getByPlaceholder(/질문을 입력하세요/)).toBeVisible({ timeout: 180000 });

    // 토글 등장 → 마인드맵으로 전환
    const mmToggle = page.getByRole('button', { name: '🗺 마인드맵' });
    await expect(mmToggle).toBeVisible();
    await mmToggle.click();

    // 마인드맵 뷰가 렌더(heading 있으면 nav, 없으면 빈 상태 note) — 둘 중 하나는 반드시 보여야 함
    const mmNav = page.getByRole('navigation', { name: '요약 마인드맵' });
    const mmEmpty = page.getByText('제목(heading)이 없어', { exact: false });
    await expect(mmNav.or(mmEmpty)).toBeVisible({ timeout: 10000 });
    // QA16(D-LOW): nav 가 떴다면(모델이 heading 을 냈다면) 실제 트리 노드가 존재해야 한다 —
    // 빈 nav 로 near-vacuous 하게 통과하지 않도록 구조적 보증(모델 비의존).
    if (await mmNav.isVisible()) {
      await expect(mmNav.getByRole('listitem').first()).toBeVisible();
    }

    // 페이지 배지가 있으면 클릭 → 원문 뷰어(우측 패널) 오픈 확인
    const badge = page.getByRole('button', { name: /^\[p\.\d+\]$/ }).first();
    if (await badge.count() > 0) {
      await badge.click();
      await expect(page.getByRole('region', { name: '원문 보기' })).toBeVisible({ timeout: 15000 });
    }

    // 텍스트 뷰로 복귀 → 마크다운 콘텐츠 영역 복원, nav 사라짐
    await page.getByRole('button', { name: '📝 텍스트' }).click();
    await expect(page.getByRole('navigation', { name: '요약 마인드맵' })).toBeHidden();

    expect(pageErrors, `page errors: ${pageErrors.map((e) => e.message).join('; ')}`).toHaveLength(0);
  } finally {
    await app.close();
  }
});

/**
 * 모델 없이 도는 쪽(CI) — 굵은 글씨도 헤딩도 쓰지 않은 요약에서 지도가 그려지는가.
 *
 * 기본 모델(gemma4:e2b)의 영어 요약이 이 꼴이다: 구획은 `Key concepts:` 같은 맨 글씨 줄, 주제는 쌍점으로 끊은
 * 목록 항목. v1.13.1 까지는 헤딩과 굵은 구조만 읽어 영어 요약의 마인드맵이 "No headings found…" 이기 일쑤였다
 * (실앱 표본 12건 중 7건).
 * 요약은 저장된 세션에 직접 심는다(지도는 요약 본문에서 만들어지므로 모델이 필요 없다). 요약 복원 → 토글 →
 * 파서 → 트리 렌더 → 배지 → 원문 뷰어의 실배선은 그대로 탄다.
 */
const PLAIN_SUMMARY = [
  'Key concepts:',
  '*   API gateway: The single entry point for every request [p.1].',
  '*   Rate limit: The number of requests one key may send in a minute [p.2].',
  '',
  'Main content:',
  '*   Routing:',
  '    *   Requests are passed on to one of three services [p.1].',
  '*   Limits: Each key may send 120 requests per minute [p.2].',
  '',
  'Key points:',
  '*   One place checks every key [p.3].',
  '',
].join('\n');

test('요약 마인드맵 — 꾸밈 없는 구획 이름과 라벨로 쓴 요약도 지도가 그려지고 배지로 원문에 간다', async () => {
  // 콜드 Electron 2회 기동.
  test.setTimeout(120000);
  const userDataDir = mkdtempSync(join(tmpdir(), 'doc-analyzer-mmplain-'));
  const docsDir = mkdtempSync(join(tmpdir(), 'doc-analyzer-mmplain-docs-'));
  const pathA = join(docsDir, 'plain.pdf');
  const pathFlush = join(docsDir, 'flush.pdf');
  const bufA = await makePdf('API Gateway');
  const bufFlush = await makePdf('FLUSH', 1);
  writeFileSync(pathA, bufA);
  writeFileSync(pathFlush, bufFlush);

  try {
    // ── 1차 기동: 문서를 열어 세션을 디스크에 남긴다 ──
    let docHash: string;
    const r1 = await launchElectron(userDataDir, {
      provider: 'claude', uiLanguage: 'en', summaryLanguage: 'en', theme: 'light', persistSessions: true,
    });
    try {
      await expect(r1.page.getByText('Drag document here or')).toBeVisible({ timeout: 15000 });
      const entry = await openAndFlushSession(r1, {
        userDataDir, fixture: pathA, header: 'plain.pdf (3p)', flushPath: pathFlush, flushBuf: bufFlush,
      });
      docHash = entry.docHash;
    } finally {
      await r1.app.close().catch(() => { /* 이미 종료 */ });
    }

    // ── 세션에 요약을 심는다 ──
    const sessionFile = join(userDataDir, 'sessions', docHash, 'session.json');
    const session = JSON.parse(readFileSync(sessionFile, 'utf-8')) as Record<string, unknown>;
    session.summaries = { full: { content: PLAIN_SUMMARY, model: 'e2e', provider: 'claude' } };
    session.summaryType = 'full';
    writeFileSync(sessionFile, JSON.stringify(session), 'utf-8');

    // ── 2차 기동: 같은 문서를 다시 열면 요약이 복원된다 ──
    const r2 = await launchElectron(userDataDir);
    try {
      await expect(r2.page.getByText('Drag document here or')).toBeVisible({ timeout: 15000 });
      await sendDropPath(r2.app, pathA, bufA.toString('base64'));
      const toggle = r2.page.getByRole('button', { name: '🗺 Mind map' });
      await expect(toggle).toBeVisible({ timeout: 60000 });
      await toggle.click();

      // 구획 3 · 그 아래 라벨 4 — 라벨 없는 항목("Requests are passed…" · "One place checks…")은 노드가 아니다.
      const nav = r2.page.getByRole('navigation', { name: 'Summary mind map' });
      await expect(nav).toBeVisible({ timeout: 10000 });
      await expect(nav.getByRole('listitem')).toHaveCount(7);
      for (const title of ['Key concepts', 'API gateway', 'Rate limit', 'Main content', 'Routing', 'Limits', 'Key points']) {
        await expect(nav.getByText(title, { exact: true })).toBeVisible();
      }

      // 라벨의 배지로 원문에 간다(`Rate limit` 의 [p.2]).
      await nav.locator('button').filter({ hasText: /^\[p\.2\]$/ }).first().click();
      await expect(r2.page.getByRole('region', { name: 'Source Viewer' })).toBeVisible({ timeout: 15000 });

      expect(r2.pageErrors, `page errors: ${r2.pageErrors.map((e) => e.message).join('; ')}`).toHaveLength(0);
    } finally {
      await r2.app.close().catch(() => { /* 이미 종료 */ });
    }
  } finally {
    cleanupDir(userDataDir);
    cleanupDir(docsDir);
  }
});

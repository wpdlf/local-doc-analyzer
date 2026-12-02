import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchElectron, cleanupDir, openAndFlushSession } from './helpers';
import { makeImagePdf, makePng } from './fixtures/make-image-pdf';

/**
 * E2E — PDF 에 들어 있는 그림이 이미지 분석 대상으로 **실제로 뽑히는가**.
 *
 * 2026-12: 뽑히지 않고 있었다. pdfjs 가 그림을 픽셀 배열(`data`)이 아니라 `bitmap`(ImageBitmap · VideoFrame)으로
 * 돌려주는데 추출기는 `data` 만 받았다 — JPEG · 무손실 · 투명 · 회색조 전부 조용히 버려져, 이미지 분석이 켜져 있어도
 * PDF 에서는 한 장도 Vision 에 가지 않았다(안내도 없었다. 그림이 없는 문서와 구분되지 않으므로).
 *
 * 유닛 테스트는 이것을 못 잡는다 — 거기서는 pdfjs 를 흉내 내는데, 그 흉내가 옛 계약(`data`)을 그대로 돌려주고
 * 있었다. pdfjs 가 무엇을 돌려주는지는 진짜 Chromium 에서 진짜 pdfjs 를 돌려야만 알 수 있다.
 *
 * 관찰 지점은 저장된 세션의 `hadImages` 다(그림이 한 장이라도 뽑혔으면 true). AI 호출 없이 판정할 수 있어
 * Ollama 가 없는 CI 에서도 돈다.
 */

const SEED = { provider: 'claude', uiLanguage: 'ko', summaryLanguage: 'ko', theme: 'light', persistSessions: true };

test('PDF 의 그림이 이미지 분석 대상으로 뽑힌다 — JPEG · 무손실 · 투명', async () => {
  test.setTimeout(180000);
  const userDataDir = mkdtempSync(join(tmpdir(), 'lpa-pdfimg-'));
  const docsDir = mkdtempSync(join(tmpdir(), 'lpa-pdfimg-docs-'));
  try {
    const r = await launchElectron(userDataDir, SEED);
    try {
      await expect(r.page.getByText('문서를 여기에 드래그하거나')).toBeVisible({ timeout: 15000 });

      // JPEG 는 인코더가 필요하다 — Electron 의 nativeImage 로 PNG 를 변환해 얻는다(바이너리 픽스처를 커밋하지 않는다).
      const jpeg = Buffer.from(await r.app.evaluate(
        ({ nativeImage }, b64) => nativeImage.createFromBuffer(Buffer.from(b64, 'base64')).toJPEG(85).toString('base64'),
        makePng({ seed: 1 }).toString('base64'),
      ), 'base64');
      expect(jpeg.subarray(0, 2).toString('hex'), 'JPEG 픽스처가 만들어졌다').toBe('ffd8');

      const flushPath = join(docsDir, 'flush.pdf');
      const flushBuf = await makeImagePdf(null);
      writeFileSync(flushPath, flushBuf);

      const CASES: [string, Buffer][] = [
        ['jpeg.pdf', await makeImagePdf({ jpeg })],
        ['lossless.pdf', await makeImagePdf({ png: makePng({ seed: 2 }) })],
        ['transparent.pdf', await makeImagePdf({ png: makePng({ seed: 3, transparent: true }) })],
        // 대조군 — 그림이 없는 문서는 표식이 서지 않는다(표식이 늘 true 인 것이 아니다).
        ['text-only.pdf', await makeImagePdf(null)],
        // QA36: 검색 가능한 스캔(쪽 전체 그림 + 텍스트 층)의 쪽 사진은 본문과 같은 내용이라 Vision 대상이 아니다.
        // 그림은 위 lossless 와 같은 꼴이라 크기 거름에 걸린 것이 아니다 — 쪽을 덮는다는 판정만 다르다.
        ['searchable-scan.pdf', await makeImagePdf({ png: makePng({ seed: 4 }) }, { fullPage: true })],
      ];
      const hadImages: Record<string, boolean> = {};
      for (const [name, pdf] of CASES) {
        const fixture = join(docsDir, name);
        writeFileSync(fixture, pdf);
        const entry = await openAndFlushSession(r, { userDataDir, fixture, header: `${name} (1p)`, flushPath, flushBuf });
        const session = JSON.parse(readFileSync(join(userDataDir, 'sessions', entry.docHash, 'session.json'), 'utf-8')) as { hadImages?: boolean };
        hadImages[name] = session.hadImages === true;
      }

      expect(hadImages).toEqual({
        'jpeg.pdf': true, 'lossless.pdf': true, 'transparent.pdf': true, 'text-only.pdf': false, 'searchable-scan.pdf': false,
      });
      expect(r.pageErrors.map((e) => e.message), '렌더러 에러').toEqual([]);
    } finally {
      await r.app.close().catch(() => { /* 이미 종료 */ });
    }
  } finally {
    cleanupDir(userDataDir);
    cleanupDir(docsDir);
  }
});

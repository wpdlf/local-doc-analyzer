import { describe, it, expect, vi } from 'vitest';

// R38 P5 (test coverage): ai-service.ts 순수 헬퍼 — 프롬프트 빌드/분리, MIME 감지, Vision/OCR
// sanitize, 임베딩 모델 탐색. electron 의존(BrowserWindow) 때문에 import 시 모킹만 필요하고
// 이 함수들은 http 를 타지 않는 순수 로직이라 모킹 없이 직접 검증한다.

vi.mock('electron', () => ({
  BrowserWindow: class { static getAllWindows(): unknown[] { return []; } },
}));

import {
  buildPrompt,
  splitPrompt,
  detectMimeType,
  sanitizeVisionResponse,
  sanitizeOcrResponse,
  OCR_MAX_CHARS,
  checkEmbeddingAvailability,
  geminiModelUrl,
  GEMINI_EMBED_MODEL,
} from '../ai-service';

describe('splitPrompt', () => {
  it('구분자(---\\n\\n) 기준으로 system/user 분리', () => {
    expect(splitPrompt('SYS\n\n---\n\nUSER')).toEqual({ system: 'SYS', user: 'USER' });
  });

  it('구분자 없으면 전체가 user, system 빈 문자열', () => {
    expect(splitPrompt('just text')).toEqual({ system: '', user: 'just text' });
  });

  it('본문에 구분자가 또 있어도 첫 번째만 사용 (indexOf)', () => {
    const r = splitPrompt('S\n\n---\n\nbody\n\n---\n\nmore');
    expect(r.system).toBe('S');
    expect(r.user).toBe('body\n\n---\n\nmore');
  });
});

describe('detectMimeType', () => {
  it.each([
    ['/9j/4AAQ', 'image/jpeg'],
    ['iVBORw0KGgo', 'image/png'],
    ['R0lGODlh', 'image/gif'],
    ['UklGRiQ', 'image/webp'],
    ['unknownprefix', 'image/jpeg'], // fallback
  ])('%s → %s', (b64, mime) => {
    expect(detectMimeType(b64)).toBe(mime);
  });
});

describe('sanitizeVisionResponse (인젝션 방어)', () => {
  it('URL 제거', () => {
    expect(sanitizeVisionResponse('보세요 https://evil.com/x 끝')).toBe('보세요 [URL 제거됨] 끝');
  });

  it('코드블록 제거', () => {
    expect(sanitizeVisionResponse('전\n```js\nalert(1)\n```\n후')).toContain('[코드블록 제거됨]');
  });

  it('500자로 절단', () => {
    expect(sanitizeVisionResponse('가'.repeat(600)).length).toBe(500);
  });
});

describe('sanitizeOcrResponse', () => {
  it('URL 제거 (빈 문자열로)', () => {
    expect(sanitizeOcrResponse('text https://x.com more')).toBe('text  more');
  });

  // QA22(백로그): 이전 상한 4000자는 **모델 출력 예산(maxTokens 2000)보다 작았다** — 영문/혼합
  // 페이지는 토큰당 ~4자라 정상 응답이 8000자까지 나올 수 있어, 2단 조판·표가 많은 페이지의
  // 뒤쪽이 무음으로 잘린 채 요약·인용·검색에 들어갔다.
  it('모델이 정당하게 낼 수 있는 길이(8000자)는 자르지 않는다', () => {
    expect(sanitizeOcrResponse('a'.repeat(8000)).length).toBe(8000);
  });

  it('폭주 응답은 상한에서 자르되 잘린 사실을 마커로 남긴다', () => {
    const out = sanitizeOcrResponse('a'.repeat(OCR_MAX_CHARS + 500));
    expect(out.length).toBe(OCR_MAX_CHARS + '\n\n[...]'.length);
    expect(out.endsWith('[...]')).toBe(true);
  });

  it('상한 이하는 마커를 붙이지 않는다 (경계)', () => {
    const out = sanitizeOcrResponse('a'.repeat(OCR_MAX_CHARS));
    expect(out).toBe('a'.repeat(OCR_MAX_CHARS));
  });

  // QA36: 모델이 출력 상한에 걸려 끝난 쪽은 길이와 무관하게 잘린 것이다 — 같은 표식을 남긴다.
  it('출력 상한에 걸린 쪽(truncated)은 끝에 같은 마커를 붙인다', () => {
    expect(sanitizeOcrResponse('본문이 중간에서 끊', true)).toBe('본문이 중간에서 끊\n\n[...]');
  });

  it('문자 상한 초과와 출력 상한이 겹쳐도 마커는 하나다', () => {
    const out = sanitizeOcrResponse('a'.repeat(OCR_MAX_CHARS + 10), true);
    expect(out.match(/\[\.\.\.\]/g)).toHaveLength(1);
  });
});

describe('checkEmbeddingAvailability (순수 모델 탐색)', () => {
  it('우선순위순 첫 매칭 모델 반환 (prefix 매칭)', async () => {
    const r = await checkEmbeddingAvailability('http://localhost:11434', ['llama3', 'nomic-embed-text:latest']);
    expect(r).toBe('nomic-embed-text:latest');
  });

  it('우선순위: nomic 이 mxbai 보다 먼저', async () => {
    const r = await checkEmbeddingAvailability('x', ['mxbai-embed-large', 'nomic-embed-text']);
    expect(r).toBe('nomic-embed-text');
  });

  it('임베딩 모델 없으면 null', async () => {
    expect(await checkEmbeddingAvailability('x', ['llama3', 'gemma3'])).toBeNull();
  });
});

describe('geminiModelUrl (path 주입 차단)', () => {
  it('정상 모델명 → v1beta models 경로 + 메서드', () => {
    expect(geminiModelUrl('gemini-3.5-flash', 'generateContent', false))
      .toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
  });

  it('SSE 모드는 ?alt=sse 쿼리 부착', () => {
    expect(geminiModelUrl('gemini-3.5-flash', 'streamGenerateContent', true))
      .toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:streamGenerateContent?alt=sse');
  });

  it("모델명의 '/' 는 인코딩 — path segment 주입 차단 (MODEL_NAME_RE 가 '/' 허용하므로 필수)", () => {
    const url = geminiModelUrl('evil/../../v1/other', 'generateContent', false);
    expect(url).not.toContain('/evil/');
    expect(url).toContain('evil%2F..%2F..%2Fv1%2Fother');
  });

  it('GEMINI_EMBED_MODEL 상수는 batchEmbedContents 경로와 결합 가능', () => {
    expect(geminiModelUrl(GEMINI_EMBED_MODEL, 'batchEmbedContents', false))
      .toContain(`/models/${GEMINI_EMBED_MODEL}:batchEmbedContents`);
  });
});

describe('buildPrompt', () => {
  it('full 타입 한국어 — 템플릿 + 인용 규칙 주입 + 본문 포함', () => {
    const p = buildPrompt('본문내용', 'full', 'ko');
    expect(p).toContain('당신은 문서 분석 및 요약 전문가');
    expect(p).toContain('인용 규칙'); // CITATION_RULES.ko 주입
    expect(p).toContain('본문내용');
    // 인용 규칙은 system 섹션(구분자 앞)에 위치
    expect(p.indexOf('인용 규칙')).toBeLessThan(p.indexOf('---\n\n'));
  });

  it('keywords 타입 — 인용 규칙 미주입 (테이블 포맷)', () => {
    const p = buildPrompt('본문', 'keywords', 'ko');
    expect(p).not.toContain('인용 규칙');
    expect(p).toContain('키워드');
  });

  it.each([
    ['en', 'expert document analyst'],
    ['ja', 'あなたは文書の分析'],
    ['zh', '你是文档分析'],
    ['auto', 'same language as the source'],
  ])('언어 %s 템플릿 선택', (lang, marker) => {
    expect(buildPrompt('x', 'full', lang)).toContain(marker);
  });

  // QA34: v1.8.0 부터 DOCX 도 같은 프롬프트를 탄다. 역할 지시문이 "PDF 문서" 라고 못박으면 Word
  // 요약이 "이 PDF 는…" 으로 시작한다. 역할 줄(첫 줄)만 본다 — 인용 규칙의 [p.N] 설명은 별개 계약.
  it.each(['ko', 'en', 'ja', 'zh', 'auto'])('언어 %s — full/chapter/qa 역할 지시문이 포맷 중립이다', (lang) => {
    for (const type of ['full', 'chapter', 'qa'] as const) {
      const firstLine = buildPrompt('x', type, lang).split('\n')[0]!;
      expect(firstLine, `${lang}/${type}`).not.toMatch(/PDF/i);
    }
  });

  // 인용 규칙의 설명문("어느 PDF 페이지에서 왔는지")도 같은 이유로 중립화했다 — [p.N] 형식 자체는
  // 계약이라 그대로여야 한다(CITATION_REGEX 가 이 형태만 잡는다).
  it.each(['ko', 'en', 'ja', 'zh', 'auto'])('언어 %s — 인용 규칙을 포함한 프롬프트 전체가 포맷 중립이고 [p.N] 계약은 유지된다', (lang) => {
    for (const type of ['full', 'chapter', 'qa'] as const) {
      const p = buildPrompt('x', type, lang);
      expect(p, `${lang}/${type}`).not.toMatch(/PDF/i);
      expect(p, `${lang}/${type}`).toContain('[p.N]');
    }
  });

  it('알 수 없는 언어 → ko fallback', () => {
    expect(buildPrompt('x', 'full', 'fr')).toContain('한국어');
  });

  it('language 미지정 → ko 기본', () => {
    expect(buildPrompt('x', 'qa')).toContain('한국어');
  });

  it('qa/chapter 타입도 인용 규칙 주입', () => {
    expect(buildPrompt('x', 'qa', 'en')).toContain('Citation rule');
    expect(buildPrompt('x', 'chapter', 'en')).toContain('Citation rule');
  });

  // 커스텀 요약 템플릿(QA10 후속 기능): 사용자 프롬프트를 system, 문서 텍스트를 user 섹션으로 구성하고
  // 인용 규칙을 주입해 페이지 인용이 동작하며 splitPrompt 규약과 호환되는지.
  it('custom 타입 — 사용자 프롬프트 + 인용 규칙 + 본문(system/user 분리)', () => {
    const p = buildPrompt('문서본문', 'custom', 'ko', '액션 아이템을 뽑아줘');
    expect(p).toContain('액션 아이템을 뽑아줘'); // 사용자 프롬프트(system)
    expect(p).toContain('인용 규칙');            // CITATION_RULES.ko 주입
    const { system, user } = splitPrompt(p);
    expect(system).toContain('액션 아이템을 뽑아줘');
    expect(user).toBe('문서본문');
  });

  it('custom 타입 — customPrompt 가 없거나 공백이면 throw', () => {
    expect(() => buildPrompt('본문', 'custom', 'ko', '')).toThrow();
    expect(() => buildPrompt('본문', 'custom', 'ko', '   ')).toThrow();
    expect(() => buildPrompt('본문', 'custom', 'ko')).toThrow();
  });
});

/**
 * QA36: 요약 언어를 일본어 · 중국어로 골라도 gemma4:e2b 가 본문을 **한국어로** 썼다(각 3/3).
 *
 * 언어 지시가 system 섹션에만 있었고, 그 뒤로 인용 규칙과 문서 본문(수천 자)이 이어진다. 실측(QA36,
 * gemma4:e2b · 같은 프롬프트 3회씩): 문서 **뒤**(user 섹션 끝)에 그 언어로 지시를 한 줄 더 두면 ja · zh
 * 모두 3/3 정상(통합 단계 포함). zh 는 언어 줄의 "即使原文是韩语…" 가 방아쇠였다 — 그 언급만 빼도 3/3 정상,
 * 그 언급만 남기면 3/3 재현. 그래서 두 가지를 지킨다: 마지막 줄은 그 언어의 지시, 그리고 한국어 언급 금지.
 */
describe('QA36: 요약 언어 지시는 프롬프트 맨 끝에도 있다', () => {
  const TYPES = ['full', 'chapter', 'keywords', 'qa', 'custom'] as const;
  const build = (type: typeof TYPES[number], lang: string): string =>
    buildPrompt('[p.1] 본문 첫 단락\n\n[p.2] 본문 둘째 단락', type, lang, type === 'custom' ? 'Extract action items.' : undefined);
  const lastLine = (p: string): string => p.trimEnd().split('\n').pop()!;

  // 그 언어의 글자로 쓰였는지 — 지시가 영어로 바뀌어도(효과는 있었다) 통과하지 않게 문자 체계로 본다.
  const SCRIPT: Record<string, RegExp> = {
    ja: /[぀-ヿ]/,          // 가나가 있어야 일본어다(한자만이면 중국어와 구별이 안 된다)
    zh: /^[^぀-ヿ가-힯]*[一-鿿][^぀-ヿ가-힯]*$/, // 한자 · 가나 · 한글 없음
    en: /^[\x20-\x7E]+$/,           // ASCII 만
  };
  const NAMES: Record<string, RegExp> = { ja: /日本語/, zh: /中文/, en: /English/ };

  it.each(TYPES.flatMap((t) => (['ja', 'zh', 'en'] as const).map((l) => [t, l] as const)))(
    '%s · %s — 마지막 줄이 그 언어로 쓴 언어 지시다',
    (type, lang) => {
      const p = build(type, lang);
      const line = lastLine(p);
      expect(line, `${type}/${lang}: ${line}`).toMatch(SCRIPT[lang]!);
      expect(line, `${type}/${lang}: ${line}`).toMatch(NAMES[lang]!);
      // 지시는 문서 **뒤**에 있다 — user 섹션의 끝이다.
      const { user } = splitPrompt(p);
      expect(user.indexOf('본문 둘째 단락')).toBeLessThan(user.indexOf(line));
    },
  );

  // 한국어 원문 + 요약 언어 ja 는 그 언어 한 줄로는 고쳐지지 않았다(gemma4:e2b 0/5 — 수정 전에도 3/3 한국어).
  // 그 바로 앞에 영어로 "한국어로 쓰지 말 것 + 그 언어로" 를 두면 3/3. 그 언어 줄은 여전히 마지막이다.
  const EN_NAMES: Record<string, string> = { ja: 'Japanese', zh: 'Simplified Chinese', en: 'English' };
  it.each(TYPES.flatMap((t) => (['ja', 'zh', 'en'] as const).map((l) => [t, l] as const)))(
    '%s · %s — 꼬리 지시에 영어로 "한국어로 쓰지 말고 그 언어로" 가 있다',
    (type, lang) => {
      const { user } = splitPrompt(build(type, lang));
      const tail = user.slice(user.indexOf('본문 둘째 단락'));
      const enLine = tail.split('\n').find((l) => /Do not write in Korean/.test(l));
      expect(enLine, `${type}/${lang}`).toBeDefined();
      expect(enLine).toMatch(SCRIPT.en!);
      expect(enLine).toContain(`in ${EN_NAMES[lang]}`);
    },
  );

  it.each(TYPES)('%s · ko — 한국어는 꼬리 지시를 달지 않는다 (문서가 마지막)', (type) => {
    expect(lastLine(build(type, 'ko'))).toBe('[p.2] 본문 둘째 단락');
  });

  it.each(TYPES)('%s · auto — "원문 언어로" 모드에는 특정 언어 지시를 달지 않는다', (type) => {
    expect(lastLine(build(type, 'auto'))).toBe('[p.2] 본문 둘째 단락');
  });

  // 통합 단계: 렌더러가 '{그 언어로 된 통합 지시}\n\n{파트별 요약}' 을 'full' 로 보낸다(use-summarize).
  it.each(['ja', 'zh', 'en'])('통합 요약 요청(%s)도 파트별 요약 뒤에 언어 지시가 온다', (lang) => {
    const p = buildPrompt('以下は文書のセクション別要約です。\n\n## 要約1\n内容', 'full', lang);
    expect(lastLine(p)).toMatch(NAMES[lang]!);
  });

  it.each(['ja', 'zh'])('%s 프롬프트 어디에도 한국어(韓国語 · 韩语)를 언급하지 않는다', (lang) => {
    for (const type of TYPES) {
      const p = build(type, lang);
      expect(p, `${lang}/${type}`).not.toMatch(/韓国語|韩语|韓語|한국어/);
    }
  });
});

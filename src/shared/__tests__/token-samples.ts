/**
 * 토큰 추정 보정용 고정 표본 — 테스트와 실측 벤치(`.superpowers/bench/tokens-raw.bench.ts`)가
 * **같은 문자열**을 쓰도록 한 곳에 둔다. 표본을 바꾸면 실측값도 다시 재야 한다.
 */

const KO = '운영체제는 컴퓨터 하드웨어와 응용 프로그램 사이에서 자원을 관리하는 소프트웨어이다. 프로세스 스케줄링은 여러 작업이 중앙처리장치를 나누어 쓰도록 순서를 정하는 일이며, 선점형과 비선점형으로 나뉜다. 메모리 관리는 각 프로세스에 주소 공간을 배정하고, 부족할 때는 가상 메모리로 보조 기억 장치를 끌어다 쓴다. 파일 시스템은 데이터를 이름과 계층 구조로 저장해 사용자가 위치를 몰라도 찾을 수 있게 한다. 입출력 장치는 종류마다 속도가 크게 달라서 버퍼와 인터럽트로 차이를 메운다. ';
const EN = 'The operating system manages hardware resources on behalf of application programs. Process scheduling decides which task runs on the processor next, and may be preemptive or cooperative. Memory management assigns each process an address space and falls back to virtual memory when physical memory runs short. The file system stores data under names in a hierarchy so that users can find it without knowing where it lives on disk. Input and output devices differ widely in speed, so buffers and interrupts bridge the gap. ';
const JA = 'オペレーティングシステムは、コンピュータのハードウェアとアプリケーションの間で資源を管理するソフトウェアである。プロセススケジューリングは、複数の作業が中央処理装置を分け合って使えるように順序を決める仕事であり、プリエンプティブ方式と非プリエンプティブ方式に分かれる。メモリ管理は各プロセスにアドレス空間を割り当て、不足したときは仮想メモリで補助記憶装置を借りて使う。';
const ZH = '操作系统是在计算机硬件和应用程序之间管理资源的软件。进程调度决定多个任务如何轮流使用中央处理器，分为抢占式和非抢占式两种。内存管理为每个进程分配地址空间，物理内存不足时借助虚拟内存使用辅助存储设备。文件系统按名称和层次结构保存数据，使用户不必知道数据在磁盘上的位置也能找到它。';
const RU = 'Операционная система управляет аппаратными ресурсами от имени прикладных программ. Планирование процессов определяет, какая задача будет выполняться на процессоре следующей, и может быть вытесняющим или кооперативным. Управление памятью выделяет каждому процессу адресное пространство и использует виртуальную память, когда физической памяти не хватает. ';
const DE = 'Das Betriebssystem verwaltet die Hardware-Ressourcen für die Anwendungsprogramme. Die Prozessplanung entscheidet, welche Aufgabe als Nächstes auf dem Prozessor läuft, und kann präemptiv oder kooperativ sein. Die Speicherverwaltung weist jedem Prozess einen Adressraum zu und greift auf virtuellen Speicher zurück, wenn der physische Speicher knapp wird. Für größere Dateien müssen die Puffer genügend groß gewählt werden. ';
const VI = 'Hệ điều hành quản lý tài nguyên phần cứng thay cho các chương trình ứng dụng. Việc lập lịch tiến trình quyết định tác vụ nào sẽ chạy trên bộ xử lý tiếp theo. Quản lý bộ nhớ cấp cho mỗi tiến trình một không gian địa chỉ và dùng bộ nhớ ảo khi bộ nhớ vật lý không đủ. ';
const TH = 'ระบบปฏิบัติการจัดการทรัพยากรฮาร์ดแวร์แทนโปรแกรมประยุกต์ การจัดตารางกระบวนการตัดสินว่างานใดจะทำงานบนหน่วยประมวลผลเป็นลำดับถัดไป การจัดการหน่วยความจำกำหนดพื้นที่ที่อยู่ให้แต่ละกระบวนการ ';
const AR = 'يدير نظام التشغيل موارد العتاد نيابة عن البرامج التطبيقية. تحدد جدولة العمليات المهمة التي ستعمل على المعالج بعد ذلك. تخصص إدارة الذاكرة لكل عملية مساحة عناوين وتستخدم الذاكرة الافتراضية عند نقص الذاكرة الفعلية. ';

const NUL = String.fromCharCode(0);

/**
 * 옛한글 — 확장 자모(초성 U+A960–A97F · 중성/종성 U+D7B0–D7FF)가 섞인 조합형 음절. 완성형이 없어 NFC 로
 * 정규화해도 자모열로 남는다. 코드포인트로 만든다(편집 도구가 \u 이스케이프를 원시 문자로 바꾼 전례가 있다).
 */
const OLD_HANGUL = [
  [0xA960, 0x1161, 0x11A8], [0x1100, 0xD7B0, 0x11AB], [0xA964, 0x1169, 0xD7CB], [0x1112, 0xD7C3],
  [0xA97C, 0x1173, 0x11AF], [0x1109, 0x119E, 0xD7DD], [0x110B, 0x1175, 0x20], [0xA966, 0x1166, 0x11B7],
].map((cps) => String.fromCharCode(...cps)).join('');

/** `s` 를 이어 붙여 정확히 `chars` 자로 맞춘다. */
export function rep(s: string, chars: number): string {
  return s.repeat(Math.ceil(chars / s.length)).slice(0, chars);
}

/**
 * API 명세서 꼴의 합성 문서 — 토큰을 가장 많이 먹는 실문서 유형을 흉내 낸다.
 * (PDF 표는 셀마다 줄이 바뀌어 나오고, 예시 JSON 은 들여쓰기·숫자·날짜투성이다.)
 * 난수 없이 결정적으로 만든다.
 */
export function makeApiDoc(chars: number): string {
  const fields = ['requestCount', 'successCount', 'failCount', 'readCount', 'clickCount', 'elapsedDay'];
  let out = '';
  for (let i = 0; out.length < chars; i++) {
    const day = String((i % 28) + 1).padStart(2, '0');
    out += `[p.${12 + i}] 3.${i + 1} 일별 통계 조회 API\n`;
    out += `GET /v2/stats/daily?profile={profileKey}&date=202510${day}\n`;
    out += '키\n타입\n필수\n설명\n';
    out += 'userid\ntext(20)\nY\n계정 아이디\n';
    out += 'date\ntext(8)\nY\n조회 일자(yyyyMMdd)\n';
    out += 'templateCode\ntext(30)\nN\n템플릿 코드\n\n';
    out += '{\n    "code": "success",\n    "message": "조회성공",\n    "data": [\n        {\n';
    out += `            "date": "2025-10-${day}",\n`;
    for (let f = 0; f < fields.length; f++) {
      out += `            "${fields[f]}": ${1000 + ((i * 7919 + f * 104729) % 90000)},\n`;
    }
    out += `            "successRate": ${(90 + (i % 10)).toFixed(0)}.${String((i * 37) % 100).padStart(2, '0')}\n`;
    out += '        }\n    ]\n}\n\n';
  }
  return out.slice(0, chars);
}

/**
 * 요약 경로가 실제로 모델에 넣는 꼴의 문서 — 단락마다 쪽 라벨(`[p.N] `)이 붙는다.
 * 라벨도 토큰을 먹으므로(숫자·대괄호) 밀도를 잴 때는 라벨까지 넣은 채로 재야 한다.
 */
export function makeLabeledDoc(paragraph: string, pages: number, perPage = 6): string {
  let out = '';
  for (let p = 1; p <= pages; p++) {
    for (let i = 0; i < perPage; i++) out += `[p.${p}] ${paragraph.trim()}

`;
  }
  return out;
}

/** 산문 한 단락(한국어·영어) — 라벨 문서 표본과 예산 테스트가 같은 문장을 쓴다. */
export const KO_PARAGRAPH = KO.trim();
export const EN_PARAGRAPH = EN.trim();

/** 표본 본문. 키 순서가 벤치 출력 순서다. */
export const TOKEN_SAMPLES: Record<string, string> = {
  ko_prose: rep(KO, 3000),
  en_prose: rep(EN, 3000),
  ko_lines: rep(KO, 3000).replace(/ /g, '\n'),
  en_lines: rep(EN, 3000).replace(/ /g, '\n'),
  ko_nospace: rep(KO, 3000).replace(/ /g, ''),
  digits_run: rep('3141592653589793238462643383279502884197', 2000),
  digits_spaced: rep('2024 10 30 1234 56 7 890 42 3 15 100 2500 77 9 61 408 ', 2000),
  digits_grouped: rep('1,234,567 2024-10-30 3.14 0.5 12:30 99.9% 010-1234-5678 ', 2000),
  json: rep('{"userId": "abc123", "count": 42, "items": ["x", "y"], "ok": true, "ratio": 0.75, "name": null}, ', 2400),
  json_lines: rep('{\n"userId": "abc123",\n"count": 42,\n"items": [\n"x",\n"y"\n],\n"ok": true\n},\n', 2400),
  punct_run: rep('-----=====.....,,,,,;;;;;::::://///()()()[][]{}{}""\'\'', 1500),
  punct_mixed: rep('a.b(c, d); e->f = g[h] + i{j: k} | l & m ^ n ~ o ? p : q ! r @ s # t $ u % v * w \\ x ', 2000),
  ident_camel: rep('cntSuccDcFriend cntSuccDcAgreed getUserProfile maxChunkSize parseCitations resolveNumCtx ', 2400),
  ident_snake: rep('template_code group_tag_key message_spec elapsed_day list_orders user_profile_id ', 2400),
  ident_upper: rep('BASIC FREESTYLE HTTP_STATUS MAX_NUM_CTX OUTPUT_RESERVE_TOKENS API KEY URL JSON ', 2000),
  spaces_indent: rep('    alpha\n        beta\n            gamma\n                delta\n', 2400),
  newlines_blank: rep('가나다\n\n라마바\n\n\n사아자\n', 1500),
  table_cells: rep('키\n타입\n설명\ncode\ntext\n요청성공\ndate\ntext\n발송일\n', 2000),
  nul_run: NUL.repeat(600),
  nul_space: (NUL + ' ').repeat(400),
  nul_words: rep(`키${NUL}  타입${NUL}  설명${NUL}\ncode${NUL}  text${NUL}  요청성공${NUL}\n`, 1800),
  symbols: rep('● ■ → ※ ① ② ▶ · • ○ ◆ ★ ☆ ≥ ≤ ± × ÷ ㎡ ℃ ', 1200),
  fullwidth: rep('（주）　ＡＢＣ　１２３　：；，．「」『』【】', 1000),
  latin1: rep('café résumé naïve Zürich señor über façade élève ', 1500),
  url: rep('https://api.example.com/v2/users/12345/orders?limit=20&offset=40#section-3 ', 2000),
  hex_uuid: rep('3f2504e0-4f89-11d3-9a0c-0305e82c3301 0x7ffe1a2b3c4d sha256:9f86d081884c7d65 ', 2000),
  mixed_ko_en: rep('Ollama 서버의 num_ctx 기본값은 4096 이며, API 요청마다 options 로 바꿀 수 있다(v0.40.4 기준). ', 3000),
  api_doc: makeApiDoc(4000),
  ja_prose: rep(JA, 2000),
  zh_prose: rep(ZH, 2000),
  ru_prose: rep(RU, 3000),
  de_prose: rep(DE, 3000),
  vi_prose: rep(VI, 3000),
  th_prose: rep(TH, 2000),
  ar_prose: rep(AR, 2000),
  ko_doc: makeLabeledDoc(KO, 40).slice(0, 4000),
  en_doc: makeLabeledDoc(EN, 40).slice(0, 4000),
  emoji: rep('😀🎉🚀✅❌📌🔥💡📊 ', 600),
  // QA36: 자소가 분리된(NFD) 한국어 — macOS 에서 만든 파일 · 일부 PDF 가 이렇게 준다. 음절 하나가 자모 2~3개로
  // 늘어나고, 바이트 단위 토크나이저(llama3.2)는 자모 하나에 토큰 두세 개를 쓴다.
  ko_nfd: rep(KO, 1500).normalize('NFD'),
  old_hangul: rep(OLD_HANGUL, 1500),
  compat_jamo: rep('ㄱ. ㄴ. ㄷ. ㅏ ㅓ ㅗ ㅜ ㅋㅋㅋ ㅎㅎ ㅠㅠ ', 1000),
};

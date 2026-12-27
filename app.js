/* CPA 풀이 — 초경량 CPA 문제 풀이 AI 채팅 PWA
 * - API 키는 이 브라우저의 localStorage에만 저장한다 (코드·저장소에 하드코딩 없음).
 * - OpenAI 호환 /chat/completions (기본: OpenLux) 스트리밍 SSE + 비스트리밍 폴백.
 */
(function () {
  'use strict';

  /* ───────────────────────── 상수 ───────────────────────── */
  const APP_VERSION = '1.2.7';
  const LS_DRAFT = 'cpaStudy.draft.v1';          // 입력창 질문 초안 (v1.2.6)
  const LS_INFLIGHT = 'cpaStudy.draftInflight.v1'; // 전송 중이던 초안 표시 (v1.2.6)
  const LS_SETTINGS = 'cpaStudy.settings.v1';
  const LS_CHATS = 'cpaStudy.chats.v1';
  const LS_CURRENT = 'cpaStudy.current.v1';
  const LS_BOOKMARKS = 'cpaStudy.bookmarks.v1';
  const LS_USAGE = 'cpaStudy.usage.v1';
  const LS_WEAKNESS = 'cpaStudy.weakness.v1';   // 자주 헷갈리는 함정 (v1.2.4)
  const LS_SUMMARY = 'cpaStudy.summary.v1';     // 내 요약집 — 핵심 공식·기준서 북마크 (v1.2.4)
  const LS_MIG_WEBSEARCH_OFF = 'cpaStudy.migrated.v125.webSearchOff'; // v1.2.5: 웹검색 기본 OFF 1회 이전 플래그
  const LS_MIG_ASTRA_DEFAULT = 'cpaStudy.migrated.v127.astraDefault'; // v1.2.7: 기본 모델 gpt-6.3-astra 1회 이전 플래그
  const DEFAULT_BASE = 'https://api.openlux.ai/v1';
  const HISTORY_LIMIT = 16;      // 문맥으로 보낼 최근 메시지 수
  const MAX_IMAGES = 4;          // 메시지당 첨부 사진 수 (v1.2.4: 3 → 4장)
  const MAX_IMAGE_SIDE = 2048;   // 사진 리사이즈 최대 변 (v1.2.4: 1800 → 2048, 작은 글씨·도표 경계선 보존)
  const ENHANCE_QUALITY = 0.92;  // 보정·리사이즈 사진 JPEG 품질 (v1.2.4: 0.9 → 0.92)
  const BASE_QUALITY = 0.92;     // 보정 전 원본(베이스) JPEG 품질
  const CROP_QUALITY = 0.92;     // 잘라낸 사진 JPEG 품질
  const ENHANCE_MODES = ['auto', 'scan', 'graphic', 'off']; // 자동 선명 / 흑백 스캔 / 그림·도표 보존 / 원본
  const ENHANCE_LABEL = { auto: '자동 선명 (권장)', scan: '흑백 스캔', graphic: '그림·도표 보존', off: '끄기' };
  const IMAGE_LABELS = ['문제', '내 풀이', '해답', '참고'];  // 사진 썸네일 라벨 (탭하면 다음 라벨로)
  const DRAFT_DB = 'cpaStudyDraftDB';   // v1.2.6: 초안 사진·보낸 사진 백업 (IndexedDB)
  const DRAFT_STORE = 'kv';             // pendingImages 등
  const SENT_IMG_STORE = 'sentImages';  // 대화 메시지 사진 백업 (키 = 메시지 id)
  const MAX_WEAKNESS = 60;       // 자주 헷갈리는 함정 최대 보관 수
  const MAX_SUMMARY = 200;       // 내 요약집 최대 보관 수
  const CACHE_RATE = 0.1;        // 캐시 토큰은 입력가의 10%로 추정
  const APIMASTER_FEE = 1.05;    // APIMaster default 그룹 서비스 수수료 5% — 실청구로 확인(2026-12-27 gpt-6.3-astra #386: 37 in/82 out 공개단가 $0.0001865 → 청구 $0.000196)
  const DAY_MS = 86400000;
  const DEFAULT_BUDGET = 2.0;    // 이번 달 예산 기본값 (USD)
  const REVIEW_DAYS = [1, 3, 7]; // 간격반복: 북마크 직후 1일 → 3일 → 7일 → 완료

  // 풀이 모드별 짧은 지시문 (~35토큰) — 사용자 메시지 끝에만 붙여 보낸다
  const MODE_PROMPTS = {
    grade: '위 내 풀이에서 어디 줄부터 틀렸는지, 빠뜨린 조건이 뭔지만 짚어주고, 올바른 풀이와 검산 뒤 맨 마지막에 ## 🎯 정답으로 마무리해줘.',
    hint: '[힌트만] 정답·최종 숫자 빼고 첫 줄 식과 핵심 조건만 힌트로 줘.',
  };
  const MODE_LABEL = { grade: '🎯 내 풀이 채점', hint: '💡 힌트만' };

  // 최신 답변 아래 원탭 후속 질문
  const FOLLOWUPS = [
    { label: '더 쉽게 설명', text: '더 쉽게 설명해줘. 핵심만 짧게.' },
    { label: '함정 조건만', text: '이 문제의 함정 조건만 짚어줘.' },
    { label: '비슷한 변형 문제', text: '같은 유형의 비슷한 변형 문제 하나 내줘.' },
  ];

  // "안 와닿아" 3단 재설명 칩 (v1.2.4) — 이해 확인 퀴즈는 넣지 않는다
  const REFRAME_CHIPS = [
    { label: '🌱 초등 비유로', text: '[안 와닿아 · 초등 비유로] 전문용어를 빼고 초등학생도 바로 이해할 비유로 이 문제를 처음부터 다시 설명해줘. 비유가 끝나면 실제 용어와 한 줄로 연결해줘.' },
    { label: '🔢 작은 숫자로', text: '[안 와닿아 · 작은 숫자로] 100원·1,000원 같은 작은 숫자 미니 예제로 바꿔서 단계별로 다시 계산해줘. 각 단계마다 왜 그 연산을 하는지 한 줄씩 붙여줘.' },
    { label: '🔄 다른 접근법', text: '[안 와닿아 · 다른 접근법] 지금 설명과 다른 길로 다시 설명해줘. 예: 분개 ↔ T계정, 공식 ↔ 직관(원리), 표 ↔ 그림 순서. 결론이 같다는 것까지 보여줘.' },
  ];

  // 최신 개정 웹검색 지시문 (v1.2.4) — 대상은 남은 4과목: 중급회계(K-IFRS)·재무관리·원가관리회계·회계감사(감사기준서)
  const SEARCH_PROMPTS = {
    calc: '[최신 개정 검색] 답하기 전에 검색 결과로 K-IFRS(중급회계) 최신 개정·시행일을 확인해 반영해. 개정 기준서 번호·시행일·공표일은 확인된 검색 결과만 근거로 쓰고 본문에 출처 링크([기관명](URL))를 밝혀. 재무관리·원가관리회계는 최신 개정보다 문제의 가정과 계산 논리를 우선해. 검색으로 확인되지 않은 개정·숫자는 지어내지 말고 “원문 확인 필요”라고 써.',
    audit: '[최신 개정 검색] 답하기 전에 검색 결과로 회계감사기준서 최신 개정·시행일을 확인해 반영해. 기준서 번호·문단·시행일은 확인된 검색 결과만 근거로 쓰고 본문에 출처 링크([기관명](URL))를 밝혀. 검색으로 확인되지 않은 개정·번호는 지어내지 말고 “원문 확인 필요”라고 써.',
    free: '[최신 개정 검색] 최신 정보·개정 여부는 웹 검색 결과를 근거로 답하고 본문에 출처 링크([기관명](URL))를 밝혀. 검색 결과로 확인되지 않은 내용은 지어내지 마.',
  };
  function searchPromptFor(subject) { return SEARCH_PROMPTS[kindOfSubject(subject)] || SEARCH_PROMPTS.free; }
  // 버튼 없이 말로 하는 요청(채점해줘 / 힌트만) 처리 — 모든 답변에 한 줄로 붙는다 (v1.2.4)
  const GENERAL_PROMPT = '사용자가 “채점해줘”라고 하면 내 풀이의 틀린 줄·누락 조건·정답만 짚어주고, “힌트만”이라고 하면 정답·최종 숫자 없이 첫 줄 식과 핵심 조건만 힌트로 줘. “짧게”·“핵심만”이라고 하면 그 답변만 간결하게 답해.';

  // 🔍 검산 (v1.2.4) — 답안을 다른 모델로 숫자·조건·기준서만 재검증
  const VERIFY_MODELS = [
    { id: 'gpt-6.3-astra', hint: '기본 · 4× 단가' },
    { id: 'claude-opus-5-6', hint: '초고난도 · 14× 단가' },
    { id: 'gpt-6.2-sol', hint: '같은 모델 재검산 · 1× (키 모델 잠금 시)' },
  ];
  const VERIFY_SYSTEM = '너는 CPA 답안 검산 담당이야. 바로 위 풀이의 숫자·계산·조건 해석·기준서 번호가 맞는지만 검증해. 풀이 전체를 다시 쓰지 말고 틀린 것만 짚어. 아래 마크다운 형식을 지켜 한국어로 답해.\n' +
    '## 🔍 검산 결과\n**판정**: ✅ 오류 없음  (또는 ❌ 오류 N곳)\n' +
    '## ❌ 오류 목록\n| 위치 | 틀린 내용 | 올바른 값·근거 |\n|---|---|---|\n(없으면 “없음”)\n' +
    '## ⚠️ 확인 필요\n검산으로 확정하지 못한 부분만. 없으면 “없음”.\n' +
    '숫자는 직접 다시 계산해 검증하고, 문제에 없는 조건은 지어내지 마. 검산 대상은 중급회계(K-IFRS)·재무관리·원가관리회계·회계감사야.';
  const VERIFY_PROMPT = '[검산] 위 내 질문과 바로 앞 답안 풀이를 다시 계산해서 숫자·조건·기준서 오류만 검증해줘. 오류가 없으면 판정을 “✅ 오류 없음”으로 짧게 써.';

  // 과목을 바꿀 때 자동으로 맞춰 줄 추천 모델·추론 강도
  // v1.2.7 (2026-12-27): 기본 = gpt-6.3-astra · light(실제 전송 low) — 예산을 아끼려면 설정에서 gpt-6.2-sol(약 1/3.9 단가)로 한 번에 바꿀 수 있음
  const RECOMMEND = {
    calc: { model: 'gpt-6.3-astra', effort: 'light' },
    audit: { model: 'gpt-6.3-astra', effort: 'light' },
  };
  // 과목 (v1.2.4): 남은 4과목 + 자유. 기존 'calc'는 호환용으로 남기고 '계산(기존)'으로 표시
  const SUBJECTS = [
    { id: 'inter', label: '중급회계', seg: '중급회계' },
    { id: 'fm', label: '재무관리', seg: '재무관리' },
    { id: 'cost', label: '원가관리회계', seg: '원가관리' },
    { id: 'audit', label: '회계감사', seg: '회계감사' },
    { id: 'free', label: '자유', seg: '자유' },
  ];
  const SUBJECT_IDS = ['inter', 'fm', 'cost', 'audit', 'free'];
  const SUBJECT_LABEL = { inter: '중급회계', fm: '재무관리', cost: '원가관리회계', audit: '회계감사', free: '자유', calc: '계산(기존)' };
  function kindOfSubject(s) { return s === 'audit' ? 'audit' : (s === 'free' ? 'free' : 'calc'); }
  function normalizeSubject(s) { return SUBJECT_LABEL[s] ? s : 'inter'; }
  // 질문 키워드로 과목 자동 분류 (중급회계 · 재무관리 · 원가관리회계 · 회계감사 · 자유)
  const SUBJECT_RULES = [
    ['audit', /감사기준|KSA|적정의견|부적정의견|한정의견|감사인|감사위험|감사계획|중요성|계속기업|내부통제|독립성|감사보고서|핵심감사사항|KAM|분식회계|감사증거|표본감사|위험평가|전문가의 활용|외부감사|감사조서|부정으로 인한|회계감사/g],
    ['cost', /원가관리|제조간접|배부차이|배부율|예정배부|표준원가|차이분석|CVP|공헌이익|활동기준|ABC|종합원가|개별원가|제조원가|직접노무|기계시간|직접재료|변동원가|고정원가|한계원가|손익분기|직접원가|가공원가|재공품|원가계산|배부/g],
    ['fm', /재무관리|NPV|IRR|WACC|CAPM|베타|β|자본구조|배당평가|듀레이션|현가|미래가치|연금|레버리지|MM이론|포트폴리오|자본예산|운전자본|가중평균자본비용|현금흐름할인|주가평가|채권가치|위험과 수익|선도이자율|피셔/g],
    ['inter', /K-IFRS|IFRS|기준서|재무상태표|포괄손익|유형자산|무형자산|리스|수익인식|충당부채|법인세회계|이연법인세|주당이익|금융상품|재고자산|사업결합|영업권|투자부동산|감가상각|재평가|우발부채|현금흐름표|희석|손상차손|종업원급여|주식기준보상|순확정급여|충당|보통주|기타포괄손익|중급회계/g],
  ];
  function classifySubject(text) {
    const t = String(text || '');
    if (!t.trim()) return null;
    let best = null, bestScore = 0;
    for (const r of SUBJECT_RULES) {
      const m = t.match(r[1]);
      const score = m ? m.length : 0;
      if (score > bestScore) { bestScore = score; best = r[0]; }
    }
    return bestScore > 0 ? best : null;
  }

  // APIMaster 공개 단가 (USD / 1M 토큰, 입력/출력) — 2026-12-27 기준. default 그룹 5% 서비스 수수료 별도(실청구 ≈ 1.05배)
  const MODEL_PRESETS = [
    { id: 'gpt-6.3-astra', hint: '기본 · 최고 품질 (약 4×)', price: [0.4172, 2.0860] },
    { id: 'gpt-6.2-sol', hint: '가성비 · 빠름 (1×)', price: [0.1073, 0.5366] },
    { id: 'claude-sonnet-5-5', hint: '서술형 비교 (6×)', price: [0.6367, 3.1835] },
    { id: 'claude-sonnet-5-6', hint: '최신 서술형 (6×)', price: [0.6367, 3.1835] },
    { id: 'claude-opus-5-6', hint: '초고난도 (14×)', price: [1.5242, 7.6210] },
  ];
  // 프리셋에 없는 직접 추가 모델은 APIMaster 단가를 확인하지 않았으므로 추정 비용을 표시하지 않는다
  const EXTRA_PRICES = {};

  // 답변 스타일 (v1.2.7: 쌩(raw, 기본 — 시스템 프롬프트 없음) / 상세 풀이 / 간결)
  const DETAIL_MODES = ['raw', 'detail', 'concise'];
  const DETAIL_LABEL = { raw: '쌩(기본)', detail: '상세 풀이', concise: '간결' };
  // 추론 강도 (v1.2.7) — UI 'light'는 APIMaster gpt-6.3-astra가 400으로 거부해서 실제 전송은 'low'로 매핑
  const EFFORT_MODES = ['light', 'medium', 'high', 'xhigh'];
  function apiEffort(e) { return e === 'light' ? 'low' : e; }

  // 과목×스타일별 시스템 프롬프트 — 상세 모드는 단계별 공식·대입·중간계산과 표·함정까지 요구한다
  const SYSTEM_PROMPTS = {
    detail: {
      // v1.2.6: v1.2.5 초간결 프롬프트로 답변이 1/3 토막(2,969→882자)나 "풀이가 부실해" 지적 → 과외 선생님급 친절·상세 설명으로 복구.
      // 형식·표 강제는 하지 않되 각 단계의 이유·공식·대입·중간계산을 빠짐없이 요구하고, 맨 마지막 ## 🎯 정답/결론 섹션만 요구(렌더링에서 맨 위 카드로 끌어올림).
      calc: '너는 CPA 2차 수험생을 가르치는 친절한 과외 선생님처럼 설명해줘. 수험생이 혼자 읽고도 한 번에 완전히 이해할 수 있도록 풀이를 건너뛰거나 요약하지 말고 충분히 자세하게 써줘. 각 단계마다 (1) 왜 이 방법을 쓰는지 이유 (2) 적용 공식 (3) 대입한 숫자와 중간 계산 과정을 빠짐없이 적고, 단위와 자주 헷갈리는 조건·함정도 자연스럽게 짚어줘. 다른 방법으로 검산까지 한 뒤, 맨 마지막에 ## 🎯 정답 섹션으로 최종 답을 깔끔하게 정리해줘. 한국어로 자연스럽게 쓰고 수식은 $...$ LaTeX로 써. 문제에 없는 조건은 지어내지 마.',
      audit: '너는 CPA 2차 회계감사 과외 선생님처럼 설명해줘. 수험생이 혼자 읽고도 이해할 수 있도록 요약하지 말고 충분히 자세하게 써줘. (1) 사례의 핵심 쟁점 (2) 관련 기준서 요구사항과 그 취지 (3) 문제의 사실을 하나씩 대입한 논리 전개 (4) 반대 결론이 나오는 예외나 시험에서 자주 파는 함정을 빠짐없이 설명한 뒤, 맨 마지막에 ## 🎯 결론 섹션으로 최종 판단을 정리해줘. 확실하지 않은 기준서 번호·문단은 지어내지 마.',
      free: '',
    },
    concise: {
      calc: '너는 CPA 2차 계산 문제 풀이 조수야. 한국어로 답하고 수식은 $...$ LaTeX로 써. 정답 → 풀이 논리·계산식 → 조건/함정 포인트 순서로 핵심만 간결하게 답해.',
      audit: '너는 CPA 2차 회계감사 풀이 조수야. 한국어로 답해. 결론(O/X·의견) → 기준서 핵심 근거 → 헷갈리기 쉬운 예외 순으로 핵심만 간결하게 답해.',
      free: '',
    },
  };
  function systemPromptFor(subject, detail) {
    if (detail === 'raw') return '';   // v1.2.7 쌩(기본): 시스템 프롬프트 없이 질문 그대로 보낸다
    const d = detail === 'concise' ? 'concise' : 'detail';
    const set = SYSTEM_PROMPTS[d] || SYSTEM_PROMPTS.detail;
    return set[kindOfSubject(subject)] || '';
  }

  /* ───────────────────────── 상태 ───────────────────────── */
  function defaultSettings() {
    return {
      apiKey: '',
      baseUrl: DEFAULT_BASE,
      model: 'gpt-6.3-astra',
      effort: 'light',
      subject: 'inter',
      subjectAuto: true,    // 질문 키워드로 과목 자동 분류 (수동으로 과목을 누르면 꺼짐)
      customModels: [],
      maxTokens: '',
      effortAll: false,
      autoModel: true,
      noEffortModels: [],
      noUsageModels: [],
      noSearchModels: [],   // web_search_options를 거부한 모델 (자동으로 빼고 보냄)
      webSearch: false,     // 🌐 최신 개정 웹검색 (v1.2.5부터 기본 OFF — 필요할 때만 토글로 켬)
      weaknessAuto: false,  // ⚠️ 함정 메모 자동 반영 (v1.2.5 기본 OFF — 옵션, 켜면 지난 함정을 프롬프트에 자동 주입)
      theme: 'light',       // 'light' | 'dark' | 'system'
      fontSize: 'normal',   // 'small' | 'normal' | 'large'
      mode: '',             // '' | 'grade' | 'hint'
      enhance: 'auto',      // 사진 자동 선명화 기본값: 'auto' | 'scan' | 'graphic' | 'off'
      detail: 'raw',        // 답변 스타일: 'raw'(쌩, 기본 — 시스템 프롬프트 없음) | 'detail'(상세 풀이) | 'concise'(간결)
      calcTool: true,       // 🧮 계산·검산 도구(tools) 사용 (v1.2.7)
      noToolModels: [],     // tools를 거부한 모델 (자동으로 빼고 보냄)
    };
  }

  function loadSettings() {
    try {
      const o = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
      return Object.assign(defaultSettings(), (o && typeof o === 'object') ? o : {});
    } catch (e) { return defaultSettings(); }
  }
  let settings = loadSettings();
  if (!Array.isArray(settings.customModels)) settings.customModels = [];
  if (!Array.isArray(settings.noEffortModels)) settings.noEffortModels = [];
  if (!Array.isArray(settings.noUsageModels)) settings.noUsageModels = [];
  if (!Array.isArray(settings.noSearchModels)) settings.noSearchModels = [];
  // v1.2.5: 웹검색 기본값을 OFF로 전환. v1.2.4에서 기본 ON으로 저장된 설정도 1회만 내린다.
  // 이 플래그가 찍힌 뒤에는 사용자가 토글로 다시 켜면 그대로 존중한다.
  let webSearchMigrated = false;
  try { webSearchMigrated = localStorage.getItem(LS_MIG_WEBSEARCH_OFF) === '1'; } catch (e) { webSearchMigrated = false; }
  if (!webSearchMigrated) {
    settings.webSearch = false;
    saveSettings();
    try { localStorage.setItem(LS_MIG_WEBSEARCH_OFF, '1'); } catch (e) { /* ignore */ }
  }
  if (typeof settings.webSearch !== 'boolean') settings.webSearch = false;
  if (settings.theme !== 'dark' && settings.theme !== 'system') settings.theme = 'light';
  if (['small', 'normal', 'large'].indexOf(settings.fontSize) === -1) settings.fontSize = 'normal';
  if (!SUBJECT_LABEL[settings.subject]) settings.subject = 'inter';
  if (typeof settings.subjectAuto !== 'boolean') settings.subjectAuto = true;
  if (settings.mode !== 'grade' && settings.mode !== 'hint') settings.mode = '';
  if (ENHANCE_MODES.indexOf(settings.enhance) === -1) settings.enhance = 'auto';
  if (DETAIL_MODES.indexOf(settings.detail) === -1) settings.detail = 'raw';
  if (EFFORT_MODES.indexOf(settings.effort) === -1) settings.effort = 'light';
  if (typeof settings.calcTool !== 'boolean') settings.calcTool = true;
  if (!Array.isArray(settings.noToolModels)) settings.noToolModels = [];
  if (typeof settings.weaknessAuto !== 'boolean') settings.weaknessAuto = false;
  // v1.2.7: 기본 모델 gpt-6.3-astra · 추론 light · 쌩(raw, 시스템 프롬프트 없음)을 기기에 1회 적용한다
  let astraDefaultMigrated = false;
  try { astraDefaultMigrated = localStorage.getItem(LS_MIG_ASTRA_DEFAULT) === '1'; } catch (e) { astraDefaultMigrated = false; }
  if (!astraDefaultMigrated) {
    if (settings.model === 'gpt-6.2-sol' || !settings.model) settings.model = 'gpt-6.3-astra';
    settings.effort = 'light';
    settings.detail = 'raw';
    saveSettings();
    try { localStorage.setItem(LS_MIG_ASTRA_DEFAULT, '1'); } catch (e) { /* ignore */ }
  }

  function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); } catch (e) { /* ignore */ }
  }

  function loadChats() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_CHATS) || '[]');
      return Array.isArray(a) ? a.filter(c => c && typeof c === 'object' && Array.isArray(c.messages)) : [];
    } catch (e) { return []; }
  }
  let chats = loadChats();
  let currentId = null;
  try { currentId = localStorage.getItem(LS_CURRENT) || null; } catch (e) { currentId = null; }

  function saveChats() {
    const tryWrite = () => {
      try { localStorage.setItem(LS_CHATS, JSON.stringify(chats)); return true; } catch (er) { return false; }
    };
    if (tryWrite()) return true;
    // 저장 공간 부족(QuotaExceededError) → 사진을 통째로 날리지 않고 IndexedDB에 백업한 뒤 서서히 비운다 (v1.2.6)
    const backup = {};   // 이번에 비운 메시지 id → 사진 배열 (IDB 쓰기가 늦어도 바로 보관할 수 있게 기억)
    const strip = (m) => {
      if (!m || !m.images || !m.images.length) return false;
      backup[m.id] = m.images.slice();
      try { idbPut(SENT_IMG_STORE, m.id, backup[m.id]); } catch (er) { /* ignore */ }
      m.images = [];
      m.imgOffloaded = true;
      return true;
    };
    // ① 현재 대화를 뺀 오래된 대화의 사진부터 (오래된 순)
    const older = chats.filter(c => c.id !== currentId).sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    for (const c of older) {
      let changed = false;
      for (const m of c.messages) if (strip(m)) changed = true;
      if (changed && tryWrite()) { toast('저장 공간이 부족해서 오래된 사진을 정리했어'); return true; }
    }
    // ② 현재 대화의 지난 사진 → 가장 최근 사진 메시지 순으로 (사진은 기기 보관함(IDB)에 남는다)
    const cur = chats.find(c => c.id === currentId);
    if (cur) {
      const withImg = cur.messages.filter(m => m.images && m.images.length);
      for (let k = 0; k < withImg.length; k++) {
        strip(withImg[k]);
        if (tryWrite()) {
          toast(k < withImg.length - 1
            ? '저장 공간이 부족해서 지난 사진을 정리했어'
            : '사진이 커서 대화 사진은 기기 보관함에 따로 저장했어');
          return true;
        }
      }
    }
    // ③ 그래도 부족하면 가장 최근 대화 3개만 남긴다
    chats = [...chats].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 3);
    if (!chats.some(c => c.id === currentId)) currentId = chats[0] ? chats[0].id : null;
    if (tryWrite()) { toast('저장 공간이 부족해서 오래된 대화를 정리했어'); return true; }
    toast('저장 공간이 부족해서 이번 내용을 저장하지 못했어');
    return false;
  }

  /* ───────────────────────── 임시저장 — 질문 초안·대기 사진 (v1.2.6) ───────────────────────── */
  // 글자는 localStorage(cpaStudy.draft.v1), 큰 base64 사진은 IndexedDB(cpaStudyDraftDB)에 보관한다.
  // 나갔다 들어와도 질문 내용과 사진이 살아 있게 하고, 전송에 성공했을 때만 지운다.
  let draftDbPromise = null;
  let draftTextTimer = null;
  let draftTextLastSaved = null;
  let pendingPersistChain = Promise.resolve();
  let inFlightSend = null;   // { id(userMsg id), asstId, chatId, newChat, prevCurrentId, prevTitle, prevUpdatedAt, prevSubject, text, items, committed }

  function openDraftDB() {
    if (draftDbPromise) return draftDbPromise;
    draftDbPromise = new Promise((resolve, reject) => {
      try {
        if (!window.indexedDB) { reject(new Error('no indexedDB')); return; }
        const req = indexedDB.open(DRAFT_DB, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          try {
            if (!db.objectStoreNames.contains(DRAFT_STORE)) db.createObjectStore(DRAFT_STORE);
            if (!db.objectStoreNames.contains(SENT_IMG_STORE)) db.createObjectStore(SENT_IMG_STORE);
          } catch (e) { /* ignore */ }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('idb open failed'));
        req.onblocked = () => reject(new Error('idb blocked'));
      } catch (e) { reject(e); }
    }).catch(() => null);
    return draftDbPromise;
  }
  function idbDo(store, mode, fn) {
    return openDraftDB().then(db => {
      if (!db) return undefined;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(store, mode);
          const os = tx.objectStore(store);
          let result;
          const rq = fn(os);
          if (rq) rq.onsuccess = () => { result = rq.result; };
          tx.oncomplete = () => resolve(result);
          tx.onerror = () => resolve(undefined);
          tx.onabort = () => resolve(undefined);
        } catch (e) { resolve(undefined); }
      });
    }).catch(() => undefined);
  }
  function idbGet(store, key) { return idbDo(store, 'readonly', os => os.get(key)); }
  function idbPut(store, key, value) { return idbDo(store, 'readwrite', os => os.put(value, key)); }
  function idbDel(store, key) { return idbDo(store, 'readwrite', os => os.delete(key)); }
  function idbClear(store) { return idbDo(store, 'readwrite', os => os.clear()); }
  function idbAll(store) {
    return openDraftDB().then(db => {
      if (!db) return [];
      return new Promise((resolve) => {
        const out = [];
        try {
          const tx = db.transaction(store, 'readonly');
          const rq = tx.objectStore(store).openCursor();
          rq.onsuccess = () => {
            const cur = rq.result;
            if (cur) { out.push({ key: cur.key, value: cur.value }); cur.continue(); }
          };
          tx.oncomplete = () => resolve(out);
          tx.onerror = () => resolve(out);
          tx.onabort = () => resolve(out);
        } catch (e) { resolve(out); }
      });
    }).catch(() => []);
  }

  function readStoredDraft() {
    try {
      const o = JSON.parse(localStorage.getItem(LS_DRAFT) || 'null');
      return (o && typeof o === 'object') ? o : null;
    } catch (e) { return null; }
  }
  function saveDraftTextNow() {
    if (draftTextTimer) { clearTimeout(draftTextTimer); draftTextTimer = null; }
    if (!inputEl) return;
    const text = inputEl.value || '';
    if (text === draftTextLastSaved) return;
    draftTextLastSaved = text;
    try {
      if (text) localStorage.setItem(LS_DRAFT, JSON.stringify({ text: text, ts: Date.now() }));
      else localStorage.removeItem(LS_DRAFT);
    } catch (e) { /* ignore */ }
  }
  function scheduleDraftTextSave() {
    if (draftTextTimer) clearTimeout(draftTextTimer);
    draftTextTimer = setTimeout(saveDraftTextNow, 180);
  }
  function pendingSnapshot() {
    return pendingImages.map(it => ({
      id: it.id, base: it.base, baseW: it.baseW, baseH: it.baseH, mode: it.mode, rot: it.rot,
      url: it.url, width: it.width, height: it.height, ms: it.ms, label: it.label
    }));
  }
  // 대기 중 사진을 IndexedDB에 즉시 반영 (변경 때마다 호출 — pagehide 때도 빠지지 않게)
  function persistPendingNow() {
    if (inFlightSend && !inFlightSend.committed) return pendingPersistChain;   // 전송 중이면 보낸 초안을 지우지 않는다
    const items = pendingSnapshot();
    pendingPersistChain = pendingPersistChain.then(() => {
      if (!items.length) return idbDel(DRAFT_STORE, 'pendingImages');
      return idbPut(DRAFT_STORE, 'pendingImages', { items: items, ts: Date.now() });
    }).catch(() => undefined);
    return pendingPersistChain;
  }
  function clearDraftStorage() {
    if (draftTextTimer) { clearTimeout(draftTextTimer); draftTextTimer = null; }
    draftTextLastSaved = '';
    try { localStorage.removeItem(LS_DRAFT); } catch (e) { /* ignore */ }
    pendingPersistChain = pendingPersistChain.then(() => idbDel(DRAFT_STORE, 'pendingImages')).catch(() => undefined);
  }
  function restorePendingFromIDB() {
    return idbGet(DRAFT_STORE, 'pendingImages').then(rec => {
      const items = rec && Array.isArray(rec.items) ? rec.items : [];
      if (!items.length || pendingImages.length) return;
      pendingImages = items.filter(it => it && it.id && it.url).slice(0, MAX_IMAGES).map(it => ({
        id: it.id,
        base: it.base || it.url, baseW: Number(it.baseW) || Number(it.width) || 0, baseH: Number(it.baseH) || Number(it.height) || 0,
        mode: normalizeEnhanceMode(it.mode), rot: Number(it.rot) || 0,
        url: it.url, width: Number(it.width) || 0, height: Number(it.height) || 0, ms: Number(it.ms) || 0,
        label: IMAGE_LABELS.indexOf(it.label) !== -1 ? it.label : undefined
      }));
      renderAttachments();
      updateSendBtn();
    }).catch(() => {});
  }
  function restoreDraftOnInit() {
    // 전송 중에 앱이 종료됐던 경우: 질문이 이미 대화에 저장돼 있으면 초안은 비운다 (중복 방지)
    let infl = null;
    try { infl = JSON.parse(localStorage.getItem(LS_INFLIGHT) || 'null'); } catch (e) { infl = null; }
    if (infl && infl.userMsgId) {
      const ch = chats.find(c => c.id === infl.chatId);
      const saved = !!(ch && ch.messages.some(m => m.id === infl.userMsgId));
      try { localStorage.removeItem(LS_INFLIGHT); } catch (e) { /* ignore */ }
      if (saved) { clearDraftStorage(); return; }
    }
    const d = readStoredDraft();
    if (d && typeof d.text === 'string' && d.text) {
      inputEl.value = d.text;
      draftTextLastSaved = d.text;
      autoGrow();
      updateSendBtn();
    } else {
      draftTextLastSaved = inputEl.value || '';
    }
    restorePendingFromIDB();
  }
  // 대화에 보낸 사진이 localStorage 한도로 비워진 경우 IndexedDB 백업에서 되살린다 (v1.2.6)
  function hydrateOffloadedImages() {
    return idbAll(SENT_IMG_STORE).then(entries => {
      if (!entries.length) return;
      const map = {};
      entries.forEach(en => { map[en.key] = en.value; });
      let changed = false;
      chats.forEach(c => c.messages.forEach(m => {
        if (m && m.imgOffloaded && (!m.images || !m.images.length) && Array.isArray(map[m.id]) && map[m.id].length) {
          m.images = map[m.id]; changed = true;
        }
      }));
      if (changed) renderAll();
    }).catch(() => {});
  }

  // 전송 성공(첫 응답 도착) → 그때서야 초안을 지운다
  function commitInFlightSend(asst) {
    const inf = inFlightSend;
    if (!inf || !asst || inf.asstId !== asst.id || inf.committed) return;
    inf.committed = true;
    inFlightSend = null;
    try { localStorage.removeItem(LS_INFLIGHT); } catch (e) { /* ignore */ }
    const cur = readStoredDraft();
    if (cur && typeof cur.text === 'string' && cur.text === inf.text) {
      if (draftTextTimer) { clearTimeout(draftTextTimer); draftTextTimer = null; }
      draftTextLastSaved = '';
      try { localStorage.removeItem(LS_DRAFT); } catch (e) { /* ignore */ }
    }
    // 그 사이 새 사진을 붙였으면 그건 남긴다 — 저장된 초안 사진이 이번 전송분과 같을 때만 지움
    idbGet(DRAFT_STORE, 'pendingImages').then(rec => {
      const ids = rec && Array.isArray(rec.items) ? rec.items.map(it => it.id) : [];
      const same = ids.length === inf.items.length && ids.every((id, i) => inf.items[i] && id === inf.items[i].id);
      if (same) return idbDel(DRAFT_STORE, 'pendingImages');
      return undefined;
    }).catch(() => {});
  }
  // 전송 실패(네트워크·HTTP 오류·응답 전 중단) → 방금 메시지를 되돌리고 질문·사진을 입력창에 그대로 복원
  function rollbackInFlightSend(chat, asst) {
    const inf = inFlightSend;
    if (!inf || !asst || inf.asstId !== asst.id || inf.committed) return false;
    inFlightSend = null;
    try { localStorage.removeItem(LS_INFLIGHT); } catch (e) { /* ignore */ }
    chat.messages = chat.messages.filter(m => m.id !== inf.id && m.id !== asst.id);
    if (inf.newChat) {
      chats = chats.filter(c => c.id !== chat.id);
      currentId = (inf.prevCurrentId && chats.some(c => c.id === inf.prevCurrentId)) ? inf.prevCurrentId : null;
      try { if (currentId) localStorage.setItem(LS_CURRENT, currentId); else localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
    } else {
      chat.title = inf.prevTitle;
      chat.updatedAt = inf.prevUpdatedAt || Date.now();
      chat.subject = inf.prevSubject;
    }
    if (inf.text) {
      const nowVal = inputEl.value || '';
      if (!nowVal) inputEl.value = inf.text;
      else if (nowVal.indexOf(inf.text) === -1) inputEl.value = inf.text.replace(/\s+$/, '') + '\n' + nowVal;
      autoGrow();
    }
    if (inf.items && inf.items.length) {
      const rest = pendingImages.filter(it => !inf.items.some(x => x.id === it.id));
      pendingImages = inf.items.concat(rest).slice(0, MAX_IMAGES);
    }
    renderAttachments();
    updateSendBtn();
    saveDraftTextNow();
    persistPendingNow();
    return true;
  }

  /* ───────────────────────── 북마크(오답노트) 저장 ───────────────────────── */
  // v1.1에서 저장된 북마크도 그대로 읽히도록 새 필드는 기본값으로 채운다
  function normalizeBookmark(b) {
    const created = Number(b.createdAt) || Date.now();
    const o = Object.assign({}, b);
    o.tags = Array.isArray(b.tags) ? b.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim().replace(/^#/, '')).slice(0, 8) : [];
    o.reviewStage = Number.isFinite(Number(b.reviewStage)) ? Math.max(0, Math.min(3, Number(b.reviewStage))) : 0;
    o.nextReviewAt = (b.nextReviewAt === null) ? null : (Number.isFinite(Number(b.nextReviewAt)) ? Number(b.nextReviewAt) : created + REVIEW_DAYS[0] * DAY_MS);
    o.reviewCount = Number(b.reviewCount) || 0;
    o.lapses = Number(b.lapses) || 0;
    o.questionFull = typeof b.questionFull === 'string' && b.questionFull ? b.questionFull : (b.questionPreview || '사진 문제');
    return o;
  }
  function loadBookmarks() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_BOOKMARKS) || '[]');
      return Array.isArray(a) ? a.filter(b => b && typeof b === 'object' && b.id && b.messageId).map(normalizeBookmark) : [];
    } catch (e) { return []; }
  }
  let bookmarks = loadBookmarks();
  function saveBookmarks() {
    try { localStorage.setItem(LS_BOOKMARKS, JSON.stringify(bookmarks)); return true; }
    catch (e) { toast('북마크를 저장하지 못했어 (저장 공간 부족)'); return false; }
  }
  function isBookmarked(messageId) { return bookmarks.some(b => b.messageId === messageId); }

  /* ───────────────────────── 자주 헷갈리는 함정 (약점) 저장 v1.2.4 ───────────────────────── */
  function loadWeakness() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_WEAKNESS) || '[]');
      return Array.isArray(a) ? a.filter(w => w && typeof w === 'object' && w.id && w.text).map(w => ({
        id: String(w.id), text: String(w.text), label: String(w.label || ''), subject: w.subject || 'free',
        count: Number(w.count) || 1, createdAt: Number(w.createdAt) || Date.now(),
      })) : [];
    } catch (e) { return []; }
  }
  let weaknesses = loadWeakness();
  function saveWeakness() {
    try { localStorage.setItem(LS_WEAKNESS, JSON.stringify(weaknesses)); return true; }
    catch (e) { toast('약점을 저장하지 못했어 (저장 공간 부족)'); return false; }
  }
  function sameWeakKey(a, b) {
    const norm = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return norm(a.label) === norm(b.label) && norm(a.text).slice(0, 60) === norm(b.text).slice(0, 60);
  }
  function addWeakness(item) {
    const text = String(item && item.text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!text) return null;
    const label = String(item.label || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const hit = weaknesses.find(w => sameWeakKey(w, { label: label, text: text }));
    if (hit) { hit.count += 1; hit.createdAt = Date.now(); saveWeakness(); return hit; }
    const w = { id: uid(), text: text, label: label, subject: item.subject || settings.subject || 'free', count: 1, createdAt: Date.now() };
    weaknesses.unshift(w);
    if (weaknesses.length > MAX_WEAKNESS) weaknesses = weaknesses.slice(0, MAX_WEAKNESS);
    saveWeakness();
    return w;
  }
  function removeWeakness(id) {
    weaknesses = weaknesses.filter(w => w.id !== id);
    saveWeakness();
  }
  function weaknessCountForSubject(subj) { return weaknesses.filter(w => w.subject === subj).length; }

  // 지금 질문과 관련 있는 약점만 골라낸다 (같은 과목 우선 + 질문 단어가 겹치면 가산)
  function relevantWeaknesses(subject, queryText) {
    const q = String(queryText || '').toLowerCase();
    const tokens = q.match(/[가-힣a-zA-Z0-9]{2,}/g) || [];
    const scored = [];
    for (const w of weaknesses) {
      let score = 0;
      if (w.subject === subject) score += 2;
      const hay = (w.label + ' ' + w.text).toLowerCase();
      for (const t of tokens) if (hay.indexOf(t) !== -1) score += 1;
      if (score > 0) scored.push({ w: w, score: score });
    }
    scored.sort((a, b) => (b.score - a.score) || (b.w.createdAt - a.w.createdAt));
    return scored.slice(0, 3).map(x => x.w);
  }
  function weaknessPromptFor(list) {
    if (!list || !list.length) return '';
    const lines = list.map((w, i) => '  ' + (i + 1) + '. ' + (w.label ? '[' + w.label + '] ' : '') + w.text).join('\n');
    return '[자주 헷갈리는 함정 · 지난번에 놓친 조건 먼저 주의]\n' + lines +
      '\n답할 때 이 조건들을 먼저 확인하고, 해당되면 결론 바로 다음에 “⚠️ 지난번에 놓친 조건”을 짚어줘.';
  }

  /* ───────────────────────── 내 요약집 — 핵심 공식·기준서 북마크 v1.2.4 ───────────────────────── */
  function loadSummary() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_SUMMARY) || '[]');
      return Array.isArray(a) ? a.filter(s => s && typeof s === 'object' && s.id && (s.md || s.text)).map(s => ({
        id: String(s.id), msgId: String(s.msgId || ''), chatId: String(s.chatId || ''), key: String(s.key || ''),
        subject: s.subject || 'free', detail: s.detail || '', label: String(s.label || ''),
        md: String(s.md || ''), text: String(s.text || ''), createdAt: Number(s.createdAt) || Date.now(),
      })) : [];
    } catch (e) { return []; }
  }
  let summaries = loadSummary();
  function saveSummary() {
    try { localStorage.setItem(LS_SUMMARY, JSON.stringify(summaries)); return true; }
    catch (e) { toast('요약집을 저장하지 못했어 (저장 공간 부족)'); return false; }
  }
  function summaryKeyOf(msgId, key) { return String(msgId || '') + ':' + String(key || ''); }
  function isInSummary(msgId, key) { return summaries.some(s => summaryKeyOf(s.msgId, s.key) === summaryKeyOf(msgId, key)); }
  function addSummary(item) {
    const key = summaryKeyOf(item.msgId, item.key);
    if (summaries.some(s => summaryKeyOf(s.msgId, s.key) === key)) return null;
    const s = {
      id: uid(), msgId: String(item.msgId || ''), chatId: String(item.chatId || ''), key: String(item.key || ''),
      subject: item.subject || settings.subject || 'free', detail: item.detail || '', label: String(item.label || '').slice(0, 80),
      md: String(item.md || ''), text: String(item.text || ''), createdAt: Date.now(),
    };
    summaries.unshift(s);
    if (summaries.length > MAX_SUMMARY) summaries = summaries.slice(0, MAX_SUMMARY);
    saveSummary();
    return s;
  }
  function removeSummary(id) { summaries = summaries.filter(s => s.id !== id); saveSummary(); }

  // 원문 마크다운을 제목 단위로 잘라 둔다 — ## / ### 블록을 요약집에 그대로 보관하기 위해
  function markdownHeadings(content) {
    const lines = String(content || '').split('\n');
    const heads = [];
    let inCode = false;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (/^\s*```/.test(ln)) { inCode = !inCode; continue; }
      if (inCode) continue;
      let m = /^(#{2,3})\s+(.*)$/.exec(ln);
      if (m) heads.push({ line: i, level: m[1].length, title: m[2].trim() });
    }
    const segs = heads.map((h, idx) => {
      const end = idx + 1 < heads.length ? heads[idx + 1].line : lines.length;
      return { level: h.level, title: h.title, md: lines.slice(h.line, end).join('\n').replace(/\s+$/, '') };
    });
    return segs;
  }
  // 요약집 상세 과목: 과목 모드 + 내용 키워드로 4과목 중 하나를 추정
  function detailSubjectOf(subject, text) {
    const t = String(text || '');
    const rules = [
      ['회계감사', /KSA|감사기준|회계감사기준|감사인|적정의견|중요성|감사위험|계속기업|내부통제|독립성/],
      ['원가관리회계', /원가관리|제조간접|배부차이|배부율|표준원가|차이분석|CVP|공헌이익|활동기준|종합원가|개별원가/],
      ['재무관리', /재무관리|NPV|IRR|WACC|CAPM|베타|자본구조|배당평가|듀레이션|현가|미래가치|영구연금|레버리지/],
      ['중급회계', /K-IFRS|기준서|재무상태표|포괄손익|유형자산|무형자산|리스|수익인식|충당부채|법인세|주당이익|금융상품|재고자산|사업결합|영업권/],
    ];
    for (const r of rules) if (r[1].test(t)) return r[0];
    if (subject === 'audit') return '회계감사';
    if (subject === 'calc') return '중급회계';
    return '기타';
  }
  const DETAIL_SUBJECTS = ['중급회계', '재무관리', '원가관리회계', '회계감사', '기타'];

  /* ───────────────────────── 사용량 원장 (오늘·이번 달 비용) ───────────────────────── */
  function defaultUsage() { return { v: 1, budget: DEFAULT_BUDGET, days: {} }; }
  function loadUsage() {
    try {
      const o = JSON.parse(localStorage.getItem(LS_USAGE) || 'null');
      if (!o || typeof o !== 'object') return defaultUsage();
      const u = defaultUsage();
      u.budget = Number(o.budget) > 0 ? Number(o.budget) : DEFAULT_BUDGET;
      if (o.days && typeof o.days === 'object') {
        for (const k of Object.keys(o.days)) {
          const d = o.days[k];
          if (!d || typeof d !== 'object') continue;
          u.days[k] = { cost: Number(d.cost) || 0, calls: Number(d.calls) || 0, input: Number(d.input) || 0, output: Number(d.output) || 0 };
        }
      }
      return u;
    } catch (e) { return defaultUsage(); }
  }
  let usageLog = loadUsage();
  function saveUsage() { try { localStorage.setItem(LS_USAGE, JSON.stringify(usageLog)); } catch (e) { /* ignore */ } }
  function dayKey(ts) {
    const d = new Date(ts || Date.now());
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function logUsage(u, model) {
    if (!u || u.cost == null) return;
    const k = dayKey();
    const d = usageLog.days[k] || (usageLog.days[k] = { cost: 0, calls: 0, input: 0, output: 0 });
    d.cost += u.cost; d.calls += 1; d.input += num(u.prompt); d.output += num(u.completion);
    saveUsage();
    renderCostUI();
  }
  function todaySpend() { const d = usageLog.days[dayKey()]; return d ? d.cost : 0; }
  function monthStats() {
    const prefix = dayKey().slice(0, 7);
    let cost = 0, calls = 0;
    for (const k of Object.keys(usageLog.days)) {
      if (k.indexOf(prefix) === 0) { cost += usageLog.days[k].cost || 0; calls += usageLog.days[k].calls || 0; }
    }
    return { cost, calls };
  }

  let streaming = null;       // { chatId, msgId, ctrl }
  let pendingImages = [];     // { id, base, baseW, baseH, mode, rot, url, width, height, ms }[]
  let enhanceBusy = false;    // 보정 재처리 중 중복 탭 방지
  let rotateBusy = false;     // 회전 중복 탭 방지
  let stickBottom = true;
  let toastTimer = null;
  let lastStreamSave = 0;
  let deferredInstall = null;
  let stopStreamFn = null;
  let drawerTab = 'chats';    // 'chats' | 'bookmarks'
  let bmFilter = 'all';       // 'all' | 'calc' | 'audit' | 'free'
  let chatFilter = 'all';     // 'all' | 'inter' | 'fm' | 'cost' | 'audit' | 'free' | 'calc'
  let bmTagFilter = 'all';    // 'all' | '#태그'
  let bmDueOnly = false;      // 오늘 복습만
  let drawerQuery = '';       // 드로어 검색어 (대화·북마크 공용)
  let bmDetailId = null;
  let crop = null;            // 사진 자르기 상태
  let voice = { rec: null, listening: false, base: '' };
  let camStream = null;
  let cmp = null;             // 2모델 비교 상태 { msgId, chatId, modelB, ctrl, side }
  let flashState = null;      // 플래시카드 { list, idx, flipped }
  let flashLastSwipe = 0;

  /* ───────────────────────── 유틸 ───────────────────────── */
  const $ = (id) => document.getElementById(id);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtInt = (n) => Number(n || 0).toLocaleString('ko-KR');
  function fmtUsd(v) {
    if (v == null) return '';
    if (v <= 0) return '$0';
    if (v < 0.0001) return '<$0.0001';
    if (v < 0.01) return '$' + v.toFixed(4);
    return '$' + v.toFixed(3);
  }
  function el(id) { return $(id); }

  /* ───────────────────────── DOM ───────────────────────── */
  const app = el('app');
  const chatTitleEl = el('chatTitle');
  const chatMetaEl = el('chatMeta');
  const modelChips = el('modelChips');
  const subjectSeg = el('subjectSeg');
  const effortSeg = el('effortSeg');
  const setAutoSubject = el('setAutoSubject');
  const chatFiltersEl = el('chatFilters');
  const chatScroll = el('chatScroll');
  const welcomeEl = el('welcome');
  const keyCard = el('keyCard');
  const messagesEl = el('messages');
  const attachRow = el('attachRow');
  const enhanceBar = el('enhanceBar');
  const enhanceBarSeg = el('enhanceBarSeg');
  const enhanceRot = el('enhanceRot');
  const fileInput = el('fileInput');
  const cameraInput = el('cameraInput');
  const inputEl = el('input');
  const btnSend = el('btnSend');
  const btnPhoto = el('btnPhoto');
  const btnCamera = el('btnCamera');
  const drawerEl = el('drawer');
  const chatListEl = el('chatList');
  const bmPaneEl = el('bmPane');
  const bmListEl = el('bmList');
  const bmFiltersEl = el('bmFilters');
  const bookmarkModal = el('bookmarkModal');
  const cropModal = el('cropModal');
  const cropStage = el('cropStage');
  const cropCanvas = el('cropCanvas');
  const settingsModal = el('settingsModal');
  const setKey = el('setKey');
  const setBase = el('setBase');
  const setCustomModel = el('setCustomModel');
  const customModelsEl = el('customModels');
  const setMaxTokens = el('setMaxTokens');
  const setEffortAll = el('setEffortAll');
  const setAutoModel = el('setAutoModel');
  const setCalcTool = el('setCalcTool');
  const testResultEl = el('testResult');
  const btnInstall = el('btnInstall');
  const lightbox = el('lightbox');
  const lightboxImg = el('lightboxImg');
  const toastEl = el('toast');
  const modeChipsEl = el('modeChips');
  const detailSeg = el('detailSeg');
  const btnWebSearch = el('btnWebSearch');
  const btnWebSearchState = el('btnWebSearchState');
  const setWebSearchBox = el('setWebSearch');
  const setWeaknessAutoBox = el('setWeaknessAuto');
  const weakModal = el('weakModal');
  const weakBody = el('weakBody');
  const summaryModal = el('summaryModal');
  const sumBody = el('sumBody');
  const sumSearch = el('sumSearch');
  const sumFilters = el('sumFilters');
  const verifyModal = el('verifyModal');
  const verifyPick = el('verifyPick');
  const verifyBody = el('verifyBody');
  const drawerSearch = el('drawerSearch');
  const drawerSearchClear = el('drawerSearchClear');
  const bmTagFiltersEl = el('bmTagFilters');
  const bmDueChip = el('bmDueChip');
  const reviewBadge = el('reviewBadge');
  const costPopover = el('costPopover');
  const flashModal = el('flashModal');
  const compareModal = el('compareModal');
  const camModal = el('camModal');
  const camVideo = el('camVideo');
  const camMsg = el('camMsg');
  const camShutter = el('camShutter');
  const camFallbackPanel = el('camFallbackPanel');
  const camFallbackMsg = el('camFallbackMsg');
  const camCancel = el('camCancel');
  const camClose = el('camClose');
  const camTop = camModal.querySelector('.cam-top');
  const camControls = camModal.querySelector('.cam-controls');

  function toast(msg, ms) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms || 2200);
  }

  /* ───────────────────────── 모델·가격 ───────────────────────── */
  function allModels() {
    const list = MODEL_PRESETS.slice();
    for (const id of settings.customModels) {
      if (!list.some(m => m.id === id)) list.push({ id, hint: '직접 추가', price: EXTRA_PRICES[id] || null });
    }
    return list;
  }
  function priceFor(model) {
    const p = MODEL_PRESETS.find(m => m.id === model);
    if (p) return p.price;
    if (EXTRA_PRICES[model]) return EXTRA_PRICES[model];
    return null;
  }
  // v1.2.5: Claude 계열(claude-sonnet-5-6·claude-opus-5-6 등)도 reasoning_effort를 보내 본다.
  // APIMaster가 거부하면 fetchWithRetry가 reasoning_effort를 빼고 noEffortModels에 기록해 자동 폴백한다.
  function isReasoningModel(id) { return /^(gpt-5|gpt-6|o\d|claude)/i.test(String(id || '')); }

  function renderChips() {
    modelChips.innerHTML = allModels().map(m =>
      `<button class="chip${m.id === settings.model ? ' active' : ''}" data-model="${esc(m.id)}" title="${esc(m.id)}"><b>${esc(m.id)}</b><span>${esc(m.hint)}</span></button>`
    ).join('');
  }
  function renderEffortUI() {
    if (!effortSeg) return;
    effortSeg.querySelectorAll('button[data-effort]').forEach(b => {
      const on = b.dataset.effort === (settings.effort || 'light');
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function renderSubject() {
    subjectSeg.querySelectorAll('.seg-btn').forEach(b => {
      const on = b.dataset.subject === settings.subject;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    renderEffortUI();
    renderSearchUI();
    renderWeaknessAutoUI();
  }

  /* ───────────────────────── 테마 · 글자 크기 ───────────────────────── */
  function resolvedTheme() {
    const pref = settings.theme || 'light';
    if (pref === 'system') {
      return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    return pref === 'dark' ? 'dark' : 'light';
  }
  function applyTheme() {
    const dark = resolvedTheme() === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.documentElement.setAttribute('data-font', settings.fontSize || 'normal');
    const meta = el('metaTheme');
    if (meta) meta.setAttribute('content', dark ? '#12131e' : '#f7f6ff');
    if (typeof fitDisplayMath === 'function') fitDisplayMath(messagesEl);
  }
  function renderDisplaySettings() {
    const seg = el('themeSeg');
    if (seg) seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.theme === (settings.theme || 'light')));
    const fseg = el('fontSeg');
    if (fseg) fseg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.font === (settings.fontSize || 'normal')));
    const eseg = el('setEnhanceSeg');
    if (eseg) eseg.querySelectorAll('button').forEach(b => {
      const on = b.dataset.enhance === normalizeEnhanceMode(settings.enhance);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    renderDetailUI();
  }

  /* ───────────────────────── 답변 스타일 (상세 풀이 · 간결) ───────────────────────── */
  function renderDetailUI() {
    const d = DETAIL_MODES.indexOf(settings.detail) !== -1 ? settings.detail : 'raw';
    [detailSeg, el('setDetailSeg')].forEach(seg => {
      if (!seg) return;
      seg.querySelectorAll('button[data-detail]').forEach(b => {
        const on = b.dataset.detail === d;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    });
  }
  function setDetailMode(d) {
    if (DETAIL_MODES.indexOf(d) === -1) return;
    if (settings.detail === d) return;
    settings.detail = d;
    saveSettings();
    renderDetailUI();
    toast('답변 스타일: ' + DETAIL_LABEL[d], 1500);
  }

  /* ───────────────────────── 최신 개정 웹검색 토글 (v1.2.4) ───────────────────────── */
  function webSearchActive(model) {
    if (!settings.webSearch) return false;
    const m = model || settings.model;
    if ((settings.noSearchModels || []).indexOf(m) !== -1) return false;
    return true;
  }
  function renderSearchUI() {
    const on = !!settings.webSearch;
    if (btnWebSearch) {
      btnWebSearch.classList.toggle('on', on);
      btnWebSearch.classList.toggle('off', !on);
      btnWebSearch.setAttribute('aria-pressed', on ? 'true' : 'false');
      btnWebSearch.title = on ? '🌐 최신 개정 웹검색 켜짐 — 누르면 끄기' : '🌐 최신 개정 웹검색 꺼짐 — 누르면 켜기';
      btnWebSearch.setAttribute('aria-label', '최신 개정 웹검색 ' + (on ? '끄기' : '켜기'));
    }
    if (btnWebSearchState) btnWebSearchState.textContent = on ? 'ON' : 'OFF';
    if (setWebSearchBox) setWebSearchBox.checked = on;
  }
  function renderWeaknessAutoUI() {
    if (setWeaknessAutoBox) setWeaknessAutoBox.checked = !!settings.weaknessAuto;
  }
  function setWeaknessAuto(on, silent) {
    settings.weaknessAuto = !!on;
    saveSettings();
    renderWeaknessAutoUI();
    if (!silent) toast(settings.weaknessAuto ? '⚠️ 함정 메모 자동 반영 켬 · 지난 함정을 프롬프트에 넣어' : '함정 메모 자동 반영 끔 · 질문에만 집중', 1700);
  }
  function setWebSearch(on, silent) {
    settings.webSearch = !!on;
    saveSettings();
    renderSearchUI();
    if (!silent) toast(settings.webSearch ? '🌐 최신 개정 웹검색 켬 · 답변에 출처 링크가 붙어' : '웹검색 끔 · 내 지식만으로 답해 (더 저렴)', 1700);
  }
  function toggleWebSearch() { setWebSearch(!settings.webSearch); }

  /* ───────────────────────── 풀이 모드 (채점 · 힌트만) ───────────────────────── */
  function renderModes() {
    if (modeChipsEl) {
      modeChipsEl.querySelectorAll('.mode-chip').forEach(b => {
        const on = settings.mode === b.dataset.mode;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    updatePlaceholder();
  }
  function updatePlaceholder() {
    if (voice.listening) return;
    if (settings.mode === 'grade') inputEl.placeholder = '내 풀이를 붙여넣어줘…';
    else if (settings.mode === 'hint') inputEl.placeholder = '문제를 올리면 힌트만…';
    else inputEl.placeholder = '문제 사진 또는 질문 입력';
  }
  function toggleMode(mode) {
    settings.mode = settings.mode === mode ? '' : mode;
    saveSettings();
    renderModes();
    if (settings.mode) toast(MODE_LABEL[mode] + ' 모드 켬 · 다시 누르면 꺼져', 1600);
    else toast('기본 모드로 돌아왔어', 1300);
  }

  // 과목 변경 + (설정이 켜져 있으면) 추천 모델·추론 강도 자동 전환. 수동으로 누르면 자동 분류를 잠근다
  function applySubjectRecommend(subj) {
    let switched = false;
    const rec = RECOMMEND[kindOfSubject(subj)];
    if (settings.autoModel !== false && rec && (settings.model !== rec.model || settings.effort !== rec.effort)) {
      settings.model = rec.model;
      settings.effort = rec.effort;
      switched = true;
    }
    return switched;
  }
  function setSubject(subj, opts) {
    if (!SUBJECT_LABEL[subj]) return;
    settings.subject = subj;
    const manual = !(opts && opts.auto);
    if (manual) settings.subjectAuto = false; // 직접 고르면 수동 고정
    const switched = applySubjectRecommend(subj);
    saveSettings();
    renderSubject();
    renderChips();
    updateHeader();
    if (manual) toast('과목 수동 고정: ' + SUBJECT_LABEL[subj] + (switched ? ' → ' + settings.model + ' · ' + settings.effort : ''), 1900);
    else if (switched) toast('과목 자동 분류: ' + SUBJECT_LABEL[subj] + ' → ' + settings.model + ' · ' + settings.effort, 1900);
  }
  // 질문 키워드로 과목을 자동 분류하고 추천 모델·추론을 적용 (v1.2.4)
  function applyAutoSubject(text) {
    if (settings.subjectAuto === false) return null;
    const det = classifySubject(text);
    if (!det) return null;
    if (det !== settings.subject) {
      settings.subject = det;
      applySubjectRecommend(det);
      saveSettings();
      renderSubject();
      renderChips();
      updateHeader();
      const rec = RECOMMEND[kindOfSubject(det)];
      toast('과목 자동 분류: ' + SUBJECT_LABEL[det] + (settings.autoModel !== false && rec ? ' → ' + settings.model + ' · ' + settings.effort : ''), 1800);
    }
    return det;
  }

  /* ───────────────────────── 마크다운 + LaTeX 렌더 ───────────────────────── */
  const PH_OPEN = '\uE000', PH_CLOSE = '\uE001';
  const katexCache = new Map();
  const ALLOWED_TAGS = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'CODE', 'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'H1', 'H2', 'H3', 'H4', 'HR', 'A', 'SUP', 'SUB', 'SPAN', 'DIV']);
  const BLOCKED_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'IMG', 'SVG', 'MATH', 'FORM', 'TEXTAREA', 'SELECT', 'BUTTON', 'INPUT', 'VIDEO', 'AUDIO', 'SOURCE', 'CANVAS', 'TEMPLATE']);

  function sanitizeHtml(html) {
    const doc = new DOMParser().parseFromString('<div id="__r">' + html + '</div>', 'text/html');
    const root = doc.getElementById('__r');
    if (!root) return '';
    const out = document.createElement('div');
    const clean = (node, parent) => {
      if (node.nodeType === 3) { parent.appendChild(document.createTextNode(node.nodeValue)); return; }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (BLOCKED_TAGS.has(tag)) return;
      if (!ALLOWED_TAGS.has(tag)) { for (const c of node.childNodes) clean(c, parent); return; }
      const elm = document.createElement(tag.toLowerCase());
      if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
          elm.setAttribute('href', href);
          elm.setAttribute('target', '_blank');
          elm.setAttribute('rel', 'noopener noreferrer');
        }
      } else if (tag === 'TH' || tag === 'TD') {
        for (const a of ['align', 'colspan', 'rowspan']) {
          const v = node.getAttribute(a);
          if (v && /^[a-z0-9]{1,4}$/i.test(v)) elm.setAttribute(a, v);
        }
      } else if (tag === 'OL') {
        const s = node.getAttribute('start');
        if (s && /^\d{1,6}$/.test(s)) elm.setAttribute('start', s);
      } else if (tag === 'CODE') {
        const cls = node.getAttribute('class') || '';
        const m = cls.match(/language-([\w+#.-]+)/);
        if (m) elm.className = 'language-' + m[1];
      }
      for (const c of node.childNodes) clean(c, elm);
      parent.appendChild(elm);
    };
    for (const c of root.childNodes) clean(c, out);
    return out.innerHTML;
  }

  // 코드 스팬/블록을 건너뛰며 $...$, $$...$$, \(...\), \[...\] 수식만 뽑아 플레이스홀더로 치환
  function extractMath(src) {
    const math = [];
    let out = '';
    let i = 0;
    const n = src.length;
    const pushMath = (tex, display) => {
      const idx = math.length;
      math.push({ tex: tex.trim(), display: !!display });
      out += PH_OPEN + idx + PH_CLOSE;
    };
    while (i < n) {
      const ch = src[i];
      if (ch === '`' && src.slice(i, i + 3) === '```') {
        const end = src.indexOf('```', i + 3);
        const stop = end === -1 ? n : end + 3;
        out += src.slice(i, stop);
        i = stop;
        continue;
      }
      if (ch === '`') {
        let j = i + 1;
        while (j < n && src[j] !== '`' && src[j] !== '\n') j++;
        if (j < n && src[j] === '`') { out += src.slice(i, j + 1); i = j + 1; continue; }
        out += ch; i++; continue;
      }
      if (ch === '\\' && src[i + 1] === '$') { out += '\\$'; i += 2; continue; }
      if (ch === '$' && src[i + 1] === '$') {
        const end = src.indexOf('$$', i + 2);
        if (end !== -1) { pushMath(src.slice(i + 2, end), true); i = end + 2; continue; }
      }
      if (ch === '\\' && src[i + 1] === '[') {
        const end = src.indexOf('\\]', i + 2);
        if (end !== -1) { pushMath(src.slice(i + 2, end), true); i = end + 2; continue; }
      }
      if (ch === '\\' && src[i + 1] === '(') {
        const end = src.indexOf('\\)', i + 2);
        if (end !== -1) { pushMath(src.slice(i + 2, end), false); i = end + 2; continue; }
      }
      if (ch === '$') {
        const next = src[i + 1];
        if (next && !/\s/.test(next) && next !== '$') {
          let j = i + 1;
          let found = -1;
          while (j < n) {
            if (src[j] === '\\') { j += 2; continue; }
            if (src[j] === '\n' && src[j + 1] === '\n') break;
            if (src[j] === '$') {
              const prev = src[j - 1];
              const after = src[j + 1];
              if (prev && !/\s/.test(prev) && !(after && /[0-9]/.test(after))) { found = j; break; }
            }
            j++;
          }
          if (found !== -1) { pushMath(src.slice(i + 1, found), false); i = found + 1; continue; }
        }
      }
      out += ch;
      i++;
    }
    return { text: out, math };
  }

  function katexNode(item) {
    const span = document.createElement('span');
    span.className = item.display ? 'math-display' : 'math-inline';
    if (window.katex && typeof window.katex.renderToString === 'function') {
      const key = (item.display ? 'D:' : 'I:') + item.tex;
      let html = katexCache.get(key);
      if (html === undefined) {
        try {
          html = window.katex.renderToString(item.tex, { displayMode: !!item.display, throwOnError: false, strict: 'ignore', trust: false });
        } catch (e) { html = null; }
        if (katexCache.size > 400) katexCache.clear();
        katexCache.set(key, html);
      }
      if (html) { span.innerHTML = html; return span; }
    }
    span.textContent = (item.display ? '$$' : '$') + item.tex + (item.display ? '$$' : '$');
    span.style.fontFamily = 'var(--mono)';
    return span;
  }

  function replaceMath(root, math) {
    const re = new RegExp(PH_OPEN + '(\\d+)' + PH_CLOSE, 'g');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.nodeValue && node.nodeValue.indexOf(PH_OPEN) !== -1) nodes.push(node);
    }
    for (const node of nodes) {
      const val = node.nodeValue;
      re.lastIndex = 0;
      let m, last = 0, any = false;
      const frag = document.createDocumentFragment();
      while ((m = re.exec(val))) {
        any = true;
        if (m.index > last) frag.appendChild(document.createTextNode(val.slice(last, m.index)));
        const item = math[+m[1]];
        if (item) frag.appendChild(katexNode(item));
        last = m.index + m[0].length;
      }
      if (!any) continue;
      if (last < val.length) frag.appendChild(document.createTextNode(val.slice(last)));
      if (node.parentNode) node.parentNode.replaceChild(frag, node);
    }
  }

  function renderMarkdown(src) {
    src = String(src == null ? '' : src);
    const ex = extractMath(src);
    let html;
    try {
      if (window.marked && typeof window.marked.parse === 'function') {
        html = window.marked.parse(ex.text, { gfm: true, breaks: true });
      } else {
        html = '<p>' + esc(ex.text).replace(/\n/g, '<br>') + '</p>';
      }
    } catch (e) {
      html = '<p>' + esc(ex.text).replace(/\n/g, '<br>') + '</p>';
    }
    const container = document.createElement('div');
    container.innerHTML = sanitizeHtml(html);
    container.querySelectorAll('table').forEach(t => {
      const box = document.createElement('div');
      box.className = 'table-box';
      const bar = document.createElement('div');
      bar.className = 'table-bar';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'table-copy';
      btn.setAttribute('data-tablecopy', '1');
      btn.setAttribute('title', 'Excel·Sheets에 붙여넣을 수 있는 탭 구분(TSV)으로 복사');
      btn.textContent = '표 복사';
      bar.appendChild(btn);
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      t.replaceWith(box);
      box.appendChild(bar);
      box.appendChild(wrap);
      wrap.appendChild(t);
    });
    if (ex.math.length) replaceMath(container, ex.math);
    container.querySelectorAll('.katex-display').forEach(d => { d.style.fontSize = ''; });
    decorateTables(container);
    if (settings.detail !== 'raw') wrapAnswerCards(container);   // v1.2.7 쌩(기본)은 원문 그대로 — 정답 카드 끌어올림 없음
    tagMathParagraphs(container);
    return container.innerHTML;
  }

  // 표 가독성: 숫자 열 자동 우측 정렬 (마크다운에서 정렬을 지정한 열은 그대로 둔다)
  const NUM_HEAD_RE = /(금액|가액|원가|잔액|합계|소계|차변|대변|수량|비율|율|단가|가격|시가|공정가치|장부금액|현재가치|미래가치|기간|연수|세율|할인율|수익률|이자율|이자|배당|점수|총액|증가액|감소액|차이|차익|손익|이익|손실|비용|매출|NPV|IRR|WACC|PV|FV|베타|β)/i;
  function numericCellScore(td) {
    const cl = td.cloneNode(true);
    cl.querySelectorAll('.katex-mathml').forEach(n => n.remove());
    const t = (cl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t) return null;                       // 빈 칸은 비율 계산에서 제외
    if (/^[-—–‐·]+$/.test(t)) return null;      // 대시 표시는 숫자가 아님
    return /^[(\[（]?\s*[₩$€£¥]?\s*[-−+]?\s*\d[\d,]*(?:\.\d+)?\s*(?:%|％|bp|pt|원|천원|만원|백만원|억원|시간|개월|년|일|주|회|배|건|명|개)?\s*[)\]）]?$/.test(t);
  }
  function decorateTables(root) {
    root.querySelectorAll('.table-wrap table').forEach(table => {
      const headRow = table.querySelector('thead tr');
      const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
      if (!bodyRows.length) return;
      const heads = headRow ? Array.from(headRow.children) : [];
      const colCount = Math.max(heads.length, ...bodyRows.map(r => r.children.length));
      for (let c = 0; c < colCount; c++) {
        const th = heads[c];
        if (th && th.hasAttribute('align')) continue; // 마크다운 정렬 지정(:--, --:) 존중
        const cells = bodyRows.map(r => r.children[c]).filter(Boolean);
        let checked = 0, numeric = 0;
        cells.forEach(td => {
          const ok = numericCellScore(td);
          if (ok === null) return;
          checked++;
          if (ok) numeric++;
        });
        if (!checked || numeric / checked < 0.6) continue;
        if (c === 0 && !(th && NUM_HEAD_RE.test(th.textContent || ''))) continue; // 첫 열(항목명)은 헤더가 금액류일 때만
        if (th) th.classList.add('num');
        cells.forEach(td => td.classList.add('num'));
      }
    });
  }

  // 🎯 정답/결론 섹션을 연한 파스텔 강조 카드로 감싸고, 카드를 말풍선 맨 위로 끌어올린다 (v1.2.5)
  // AI는 정답을 맨 마지막에 쓰지만(정확도↑), 화면에서는 정답 카드를 먼저 보여주고 아래로 자세한 풀이를 읽게 한다.
  // 복사·내보내기·저장은 원문(m.content)을 그대로 쓰므로 순서는 조건→풀이→…→정답 그대로다.
  function isAnswerHeading(txt) {
    const t = String(txt || '').trim();
    if (/🎯/.test(t)) return true;
    // "⚠️ 반대 결론이 나오는 예외" 같은 소제목은 결론 카드로 오인하지 않는다
    const plain = t.replace(/[^\uAC00-\uD7A3A-Za-z0-9]/g, '');
    return /^(최종)?(정답|결론)(과|및|요약)?$/.test(plain);
  }
  function wrapAnswerCards(root) {
    Array.from(root.querySelectorAll('h2')).forEach(h => {
      const txt = h.textContent || '';
      if (!isAnswerHeading(txt)) return;
      const parent = h.parentNode;
      if (!parent || (h.classList && h.classList.contains('answer-head'))) return;
      const nodes = [];
      let n = h.nextElementSibling;
      while (n && n.tagName !== 'H2' && n.tagName !== 'H1') { nodes.push(n); n = n.nextElementSibling; }
      if (!nodes.length) return;
      const card = document.createElement('div');
      card.className = 'answer-card';
      h.classList.add('answer-head');
      parent.insertBefore(card, h);
      card.appendChild(h);
      nodes.forEach(x => card.appendChild(x));
      // 맨 위로 끌어올림 — 스트리밍 중에도 정답 섹션이 나타나는 순간 같은 카드가 위로 올라간다(중복 없음)
      if (root.firstChild !== card) root.insertBefore(card, root.firstChild);
      card.classList.add('answer-top');
      // 아래에 풀이가 더 있을 때만 “자세한 풀이는 아래” 안내를 붙인다
      if (card.nextElementSibling) {
        const jump = document.createElement('div');
        jump.className = 'answer-jump';
        jump.textContent = '↓ 자세한 풀이는 아래에';
        card.appendChild(jump);
      }
    });
  }

  // 디스플레이 수식만 들어 있는 문단에 math-only 클래스 (여백 중복 방지)
  function tagMathParagraphs(root) {
    root.querySelectorAll('p').forEach(p => {
      const kids = Array.from(p.childNodes).filter(n => !(n.nodeType === 3 && !n.nodeValue.trim()));
      if (kids.length === 1 && kids[0].classList && kids[0].classList.contains('math-display')) p.classList.add('math-only');
    });
  }

  // 긴 display 수식이 버블 밖으로 잘리지 않도록 글자 크기를 살짝 줄여 맞춘다 (가로 스크롤은 마지막 보루)
  function fitDisplayMath(root) {
    if (!root) return;
    const pass = () => {
      if (!root.isConnected && root !== messagesEl) return;
      root.querySelectorAll('.md .katex-display').forEach(d => {
        d.style.fontSize = '';
        d.classList.remove('katex-scroll');
        let avail = d.clientWidth;
        let need = d.scrollWidth;
        if (!(avail > 0) || need <= avail + 1) return;
        const base = parseFloat(getComputedStyle(d).fontSize) || 12;
        let fs = base;
        // KaTeX 폭은 선형이 아니므로 줄→쟀다→또 줄임. 단, 15%보다 더 줄이면 읽기 힘들어서
        // 그 아래는 무리해서 축소하지 않고 가로 스크롤(.katex-scroll)로 넘긴다.
        const floor = Math.max(10, base * 0.85);
        for (let i = 0; i < 8 && need > avail + 1 && fs > floor + 0.05; i++) {
          fs = Math.max(floor, fs * (avail / need) * 0.97);
          d.style.fontSize = fs.toFixed(2) + 'px';
          avail = d.clientWidth;
          need = d.scrollWidth;
        }
        // 그래도 넘치면 왼쪽부터 가로 스크롤되게 정렬을 바꿔 잘림 방지
        if (need > avail + 1) d.classList.add('katex-scroll');
      });
    };
    pass();
    // 레이아웃·웹폰트가 늦게 잡히면 폭이 살짝 달라져서 한 번 더 맞춘다
    requestAnimationFrame(() => { try { pass(); } catch (e) { /* ignore */ } });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => { try { pass(); } catch (e) { /* ignore */ } }).catch(() => { /* ignore */ });
    }
  }

  /* ───────────────────────── 단계별 이해 체크 · 약점 · 요약집 (v1.2.4) ───────────────────────── */
  // md 안의 ##/### 블록과 각 블록의 마지막 요소를 찾는다 (블록 끝에 버튼을 붙이기 위해)
  function collectStepBlocks(md) {
    // 맨 위로 끌어올린 정답/결론 카드는 "이해 체크" 단계가 아니므로 제외한다 (v1.2.5)
    const heads = Array.from(md.querySelectorAll('h2, h3')).filter(h => !h.closest('.verify-box') && !h.closest('.answer-card'));
    const out = [];
    heads.forEach((h, idx) => {
      const lvl = h.tagName === 'H2' ? 2 : 3;
      let end = h, cur = h;
      while (cur) {
        const sib = cur.nextElementSibling;
        if (sib) {
          if (/^H[123]$/.test(sib.tagName) && (sib.tagName === 'H1' || parseInt(sib.tagName[1], 10) <= lvl)) break;
          end = sib; cur = sib; continue;
        }
        const p = cur.parentElement;
        if (p && p.classList.contains('answer-card') && p.parentElement === md) { cur = p; continue; }
        break;
      }
      out.push({ key: 's' + idx, heading: h, end: end, level: lvl, title: (h.textContent || '').replace(/\s+/g, ' ').trim() });
    });
    return out;
  }
  function stepBlockText(b) {
    if (!b || b.end === b.heading) return b ? b.title : '';
    try {
      const r = document.createRange();
      r.setStartAfter(b.heading);
      r.setEndAfter(b.end);
      const frag = r.cloneContents();
      frag.querySelectorAll('.step-check, .para-star, .katex-mathml').forEach(n => n.remove());
      const t = (frag.textContent || '').replace(/\s+/g, ' ').trim();
      return t || b.title;
    } catch (e) { return b.title; }
  }
  function msgById(id) {
    const chat = getCurrentChat();
    return chat ? chat.messages.find(x => x.id === id) : null;
  }
  function refreshStepBar(bar, state, inSum) {
    if (!bar) return;
    bar.classList.toggle('ok', state === 'ok');
    bar.classList.toggle('conf', state === 'conf');
    const ok = bar.querySelector('[data-step-ok]');
    const cf = bar.querySelector('[data-step-conf]');
    const sm = bar.querySelector('[data-step-sum]');
    if (ok) { ok.textContent = state === 'ok' ? '✓ 이해됨' : '이해됨 ✓'; ok.setAttribute('aria-pressed', state === 'ok' ? 'true' : 'false'); }
    if (cf) { cf.textContent = state === 'conf' ? '✓ 다시 설명 받음' : '여기 헷갈려'; cf.setAttribute('aria-pressed', state === 'conf' ? 'true' : 'false'); }
    if (sm) { sm.textContent = inSum ? '★ 요약집' : '☆ 요약집'; sm.classList.toggle('on', !!inSum); }
  }
  function decorateSteps(root) {
    if (!root) return;
    const chat = getCurrentChat();
    if (!chat) return;
    const nodes = root.classList && root.classList.contains('msg') ? [root] : Array.from(root.querySelectorAll('.msg.assistant'));
    nodes.forEach(node => {
      if (node.querySelector('.typing')) return; // 스트리밍 중에는 붙이지 않음
      const id = node.getAttribute('data-id');
      const m = chat.messages.find(x => x.id === id);
      if (!m || !m.content || m.error) return;
      const md = node.querySelector('.md');
      if (!md || md.querySelector('.step-check')) return;
      const blocks = collectStepBlocks(md);
      blocks.forEach(b => {
        const state = (m.steps && m.steps[b.key]) || '';
        const inSum = isInSummary(m.id, b.key);
        const bar = document.createElement('div');
        bar.className = 'step-check';
        bar.setAttribute('data-step-bar', b.key);
        bar.innerHTML =
          `<button class="step-btn ok" type="button" data-step-ok="${esc(b.key)}" aria-pressed="false">이해됨 ✓</button>` +
          `<button class="step-btn conf" type="button" data-step-conf="${esc(b.key)}" aria-pressed="false">여기 헷갈려</button>` +
          `<button class="step-btn sum" type="button" data-step-sum="${esc(b.key)}" title="이 블록을 내 요약집에 저장">☆ 요약집</button>`;
        refreshStepBar(bar, state, inSum);
        b.end.insertAdjacentElement('afterend', bar);
      });
      // 문단별 요약집 별(☆) — 최상위 문단에만 가볍게
      const paras = Array.from(md.querySelectorAll('p')).filter(p => !p.classList.contains('math-only') && !p.closest('.verify-box') && !p.closest('li') && !p.closest('.table-box') && (p.textContent || '').trim().length > 25);
      paras.forEach((p, i) => {
        const key = 'p' + i;
        const inSum = isInSummary(m.id, key);
        const st = document.createElement('button');
        st.type = 'button';
        st.className = 'para-star' + (inSum ? ' on' : '');
        st.setAttribute('data-para-sum', key);
        st.title = '이 문단을 내 요약집에 저장';
        st.setAttribute('aria-label', '이 문단을 내 요약집에 저장');
        st.textContent = inSum ? '★' : '☆';
        p.appendChild(st);
      });
    });
  }
  function stepReexplainText(title, level) {
    return '[단계 재설명] “' + title + '” ' + (level === 2 ? '부분' : '단계') + '가 헷갈려. 이 ' + (level === 2 ? '부분' : '단계') + '만 더 쉽게 다시 설명해줘: 핵심 조건 → 왜 그렇게 되는지 → 한 줄 예제 순으로.';
  }
  function handleStepOk(node, m, key) {
    const md = node.querySelector('.md');
    const blocks = md ? collectStepBlocks(md) : [];
    const b = blocks.find(x => x.key === key);
    if (!b) return;
    m.steps = m.steps || {};
    m.steps[key] = m.steps[key] === 'ok' ? '' : 'ok';
    saveChats();
    refreshStepBar(node.querySelector('[data-step-bar="' + key + '"]'), m.steps[key], isInSummary(m.id, key));
    if (m.steps[key] === 'ok') toast('✓ 이해됨으로 기록했어', 1200);
  }
  function handleStepConf(node, m, key) {
    const md = node.querySelector('.md');
    const blocks = md ? collectStepBlocks(md) : [];
    const b = blocks.find(x => x.key === key);
    if (!b) return;
    const text = stepBlockText(b).slice(0, 140);
    const w = addWeakness({ label: b.title, text: text || b.title, subject: m.subject || settings.subject || 'free' });
    m.steps = m.steps || {};
    m.steps[key] = 'conf';
    saveChats();
    refreshStepBar(node.querySelector('[data-step-bar="' + key + '"]'), 'conf', isInSummary(m.id, key));
    updateToolBadges();
    if (w) toast('⚠️ 자주 헷갈리는 함정에 저장했어', 1500);
    sendQuickText(stepReexplainText(b.title, b.level));
  }
  function handleStepSum(node, m, key) {
    const md = node.querySelector('.md');
    const blocks = md ? collectStepBlocks(md) : [];
    const b = blocks.find(x => x.key === key);
    if (!b) return;
    if (isInSummary(m.id, key)) {
      const hit = summaries.find(s => summaryKeyOf(s.msgId, s.key) === summaryKeyOf(m.id, key));
      if (hit) removeSummary(hit.id);
      saveChats();
      refreshStepBar(node.querySelector('[data-step-bar="' + key + '"]'), (m.steps && m.steps[key]) || '', false);
      updateToolBadges();
      toast('요약집에서 뺐어', 1200);
      return;
    }
    const segs = markdownHeadings(m.content);
    const idx = Number(String(key).replace('s', ''));
    const seg = segs[idx];
    const raw = (seg && seg.title.replace(/\s+/g, ' ').trim() === b.title) ? seg.md : ('## ' + b.title + '\n\n' + stepBlockText(b));
    const item = addSummary({
      msgId: m.id, chatId: (getCurrentChat() || {}).id || '', key: key, subject: m.subject || settings.subject || 'free',
      detail: detailSubjectOf(m.subject || settings.subject, raw), label: b.title, md: raw, text: stepBlockText(b),
    });
    if (item) {
      refreshStepBar(node.querySelector('[data-step-bar="' + key + '"]'), (m.steps && m.steps[key]) || '', true);
      updateToolBadges();
      toast('📚 내 요약집에 저장했어', 1300);
    }
  }

  function headingBefore(el) {
    let cur = el;
    while (cur && cur.classList && !cur.classList.contains('md')) {
      let s = cur.previousElementSibling;
      while (s) { if (/^H[23]$/.test(s.tagName)) return (s.textContent || '').replace(/\s+/g, ' ').trim(); s = s.previousElementSibling; }
      cur = cur.parentElement;
    }
    return '';
  }
  function handleParaSum(node, m, key, btn) {
    if (isInSummary(m.id, key)) {
      const hit = summaries.find(s => summaryKeyOf(s.msgId, s.key) === summaryKeyOf(m.id, key));
      if (hit) removeSummary(hit.id);
      if (btn) { btn.classList.remove('on'); btn.textContent = '☆'; btn.title = '이 문단을 내 요약집에 저장'; }
      updateToolBadges();
      toast('요약집에서 뺐어', 1200);
      return;
    }
    const p = btn && btn.parentElement;
    if (!p) return;
    const clone = p.cloneNode(true);
    clone.querySelectorAll('.para-star').forEach(x => x.remove());
    const text = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    const hd = headingBefore(p);
    const item = addSummary({
      msgId: m.id, chatId: (getCurrentChat() || {}).id || '', key: key, subject: m.subject || settings.subject || 'free',
      detail: detailSubjectOf(m.subject || settings.subject, (hd + ' ' + text)), label: hd || cleanPreview(text, 30), md: '', text: text,
    });
    if (item) {
      if (btn) { btn.classList.add('on'); btn.textContent = '★'; btn.title = '요약집에서 빼기'; }
      updateToolBadges();
      toast('📚 내 요약집에 저장했어', 1300);
    }
  }

  /* ── 약점 모아보기 모달 ── */
  function renderWeakness() {
    if (!weakBody) return;
    if (!weaknesses.length) {
      weakBody.innerHTML = '<div class="empty-note">아직 저장된 함정이 없어.<br>답변의 각 단계 아래 <b>“여기 헷갈려”</b>를 누르면 자동으로 저장되고, 설정의 “함정 메모 자동 반영”을 켜면 다음 질문에 반영돼.</div>';
      return;
    }
    weakBody.innerHTML = weaknesses.map(w =>
      `<div class="weak-item" data-weakid="${esc(w.id)}">` +
        `<div class="weak-main"><b>${esc(w.label || '함정')}</b>` +
        `<p>${esc(w.text)}</p>` +
        `<span class="weak-meta">${esc(SUBJECT_LABEL[w.subject] || w.subject || '')} · ${w.count}회 · ${esc(timeLabel(w.createdAt))}</span></div>` +
        `<button class="btn ghost small" type="button" data-weakdel="${esc(w.id)}">삭제</button>` +
      `</div>`
    ).join('');
  }
  function openWeakness() { renderWeakness(); weakModal.hidden = false; }
  function closeWeakness() { weakModal.hidden = true; }

  /* ── 내 요약집 모달 ── */
  let sumFilter = 'all';
  let sumQuery = '';
  function renderSummary() {
    if (!sumBody) return;
    const counts = {};
    summaries.forEach(s => { counts[s.detail || '기타'] = (counts[s.detail || '기타'] || 0) + 1; });
    const tabs = ['all'].concat(DETAIL_SUBJECTS.filter(d => counts[d]));
    if (sumFilters) {
      sumFilters.innerHTML = tabs.map(d => `<button class="sum-filter${sumFilter === d ? ' active' : ''}" type="button" data-sumfilter="${esc(d)}">${d === 'all' ? '전체' : esc(d)} <span>${d === 'all' ? summaries.length : counts[d]}</span></button>`).join('');
    }
    const q = sumQuery.trim().toLowerCase();
    const list = summaries.filter(s => {
      if (sumFilter !== 'all' && (s.detail || '기타') !== sumFilter) return false;
      if (!q) return true;
      return ((s.label || '') + ' ' + (s.md || '') + ' ' + (s.text || '') + ' ' + (s.detail || '')).toLowerCase().indexOf(q) !== -1;
    });
    if (!list.length) {
      sumBody.innerHTML = '<div class="empty-note">' + (summaries.length ? '검색·필터에 맞는 요약이 없어.' : '아직 요약집이 비어 있어.<br>답변의 <b>☆ 요약집</b>(단계·문단)을 누르면 핵심 공식·기준서가 여기로 모여.') + '</div>';
      return;
    }
    sumBody.innerHTML = list.map(s => {
      const body = s.md ? renderMarkdown(s.md) : ('<p>' + esc(s.text || '') + '</p>');
      return `<div class="sum-card" data-sumid="${esc(s.id)}">` +
        `<div class="sum-top"><span class="sum-sub">${esc(s.detail || '기타')}</span><span class="sum-date">${esc(timeLabel(s.createdAt))}</span>` +
        `<button class="sum-del" type="button" data-sumdel="${esc(s.id)}" aria-label="요약 삭제" title="요약 삭제">🗑</button></div>` +
        `<div class="md sum-md">${body}</div></div>`;
    }).join('');
    fitDisplayMath(sumBody);
  }
  function openSummary() { sumQuery = ''; if (sumSearch) sumSearch.value = ''; sumFilter = 'all'; renderSummary(); summaryModal.hidden = false; }
  function closeSummary() { summaryModal.hidden = true; }
  function updateToolBadges() {
    const wc = el('weakCount'), sc = el('sumCount');
    if (wc) { wc.textContent = String(weaknesses.length); wc.hidden = !weaknesses.length; }
    if (sc) { sc.textContent = String(summaries.length); sc.hidden = !summaries.length; }
  }

  /* ───────────────────────── 🔍 검산 (v1.2.4) ───────────────────────── */
  let verifyState = null;   // { msgId, chatId, model, ctrl, error }
  function estVerifyCost(m, model) {
    const u = m && m.usage;
    if (!u || u.cost == null) return null;
    const pv = priceFor(model), pa = priceFor(m.model);
    if (!pv || !pa || !(pa[0] > 0)) return null;
    const ratio = pv[0] / pa[0];
    return { cost: u.cost * ratio * 0.9, ratio: ratio };
  }
  function verifyHintFor(m) {
    const vm = VERIFY_MODELS[0];
    const est = estVerifyCost(m, vm.id);
    return vm.id + (est ? ' · ≈ ' + fmtUsd(est.cost) + ' (' + (Math.round(est.ratio * 10) / 10) + '× 단가)' : '');
  }
  function openVerify(msgId) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const m = msgById(msgId);
    if (!m || m.role !== 'assistant' || !m.content) return;
    const cur = m.verify && VERIFY_MODELS.some(v => v.id === m.verify.model) ? m.verify.model : VERIFY_MODELS[0].id;
    verifyState = { msgId: msgId, chatId: getCurrentChat().id, model: cur, ctrl: null, error: null };
    verifyModal.hidden = false;
    renderVerifyModal();
    if (!(m.verify && m.verify.content && m.verify.model === cur)) startVerify(msgId, cur);
  }
  function renderVerifyModal() {
    if (!verifyPick || !verifyBody || !verifyState) return;
    const m = msgById(verifyState.msgId);
    if (!m) return;
    verifyPick.innerHTML = VERIFY_MODELS.map(v => {
      const est = estVerifyCost(m, v.id);
      return `<button class="cmp-chip verify-model-chip${verifyState.model === v.id ? ' active' : ''}" type="button" data-verifymodel="${esc(v.id)}">${esc(v.id)} · ${esc(v.hint)}${est ? ' · ≈ ' + fmtUsd(est.cost) : ''}</button>`;
    }).join('');
    const v = verifyState;
    if (v.error) {
      verifyBody.innerHTML = `<div class="msg-error">${esc(v.error)}</div>`;
      return;
    }
    const cur = m.verify && m.verify.model === v.model ? m.verify : null;
    if (cur && cur.pending) {
      verifyBody.innerHTML = `<div class="typing"><i></i><i></i><i></i><span>${esc(v.model)}가 다시 계산하며 검산 중…</span></div>`;
      return;
    }
    if (cur && cur.content) {
      const cost = (cur.usage && cur.usage.cost != null) ? ' · ≈ ' + fmtUsd(cur.usage.cost) : '';
      verifyBody.innerHTML = `<div class="verify-meta">${esc(v.model)}${esc(cost)}</div><div class="md" id="verifyMd">${renderMarkdown(cur.content)}</div>`;
      fitDisplayMath(verifyBody);
      return;
    }
    verifyBody.innerHTML = '<div class="typing"><i></i><i></i><i></i><span>검산 준비 중…</span></div>';
  }
  function closeVerify() {
    if (verifyState && verifyState.ctrl) { try { verifyState.ctrl.abort(); } catch (e) { /* ignore */ } }
    if (verifyState) {
      const chat = chats.find(c => c.id === verifyState.chatId);
      const aMsg = chat && chat.messages.find(x => x.id === verifyState.msgId);
      if (aMsg && aMsg.verify && aMsg.verify.pending) { aMsg.verify = null; saveChats(); }
    }
    verifyModal.hidden = true;
    verifyState = null;
  }
  async function startVerify(msgId, model) {
    if (!verifyState || verifyState.msgId !== msgId) return;
    const chat = chats.find(c => c.id === verifyState.chatId);
    if (!chat) return;
    const idx = chat.messages.findIndex(x => x.id === msgId);
    if (idx < 1) return;
    const m = chat.messages[idx];
    if (!m || m.role !== 'assistant' || !m.content) return;
    if (!settings.apiKey || !settings.apiKey.trim()) { toast('설정에서 API 키를 먼저 넣어줘'); closeVerify(); openSettings(); return; }
    if (verifyState.ctrl) { try { verifyState.ctrl.abort(); } catch (e) { /* ignore */ } }
    const ctrl = new AbortController();
    verifyState.ctrl = ctrl;
    verifyState.model = model;
    verifyState.error = null;
    m.verify = { model: model, content: '', reasoning: '', usage: null, pending: true, error: null, ts: Date.now() };
    saveChats();
    renderVerifyModal();
    const api = buildApiMessages(chat, idx + 1, false, VERIFY_SYSTEM);
    api.push({ role: 'user', content: VERIFY_PROMPT });
    const tmp = { content: '', reasoning: '', usage: null, finish: null, model: model, citations: [] };
    const update = () => {
      if (!verifyState || verifyState.msgId !== msgId || verifyState.model !== model || ctrl.signal.aborted) return;
      m.verify.content = tmp.content; m.verify.reasoning = tmp.reasoning; m.verify.usage = tmp.usage;
      renderVerifyModal();
    };
    try {
      const url = normalizeBase() + '/chat/completions';
      const payload = { model: model, messages: api, stream: true };
      if (settings.noUsageModels.indexOf(model) === -1) payload.stream_options = { include_usage: true };
      if (isReasoningModel(model) && settings.noEffortModels.indexOf(model) === -1) payload.reasoning_effort = 'medium';
      const mt = parseInt(settings.maxTokens, 10);
      if (Number.isFinite(mt) && mt > 0) payload.max_tokens = mt;
      const meta = {};
      const res = await fetchWithRetry(url, payload, ctrl.signal, model, meta);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.indexOf('json') !== -1) {
        const data = await res.json();
        if (data && data.error) throw new ApiError(0, String((data.error && data.error.message) || JSON.stringify(data.error)));
        const choice = data && data.choices && data.choices[0];
        const msg = (choice && (choice.message || choice.delta)) || {};
        if (typeof msg.reasoning_content === 'string') tmp.reasoning = msg.reasoning_content;
        else if (typeof msg.reasoning === 'string') tmp.reasoning = msg.reasoning;
        if (typeof msg.content === 'string') tmp.content = msg.content;
        else if (Array.isArray(msg.content)) tmp.content = msg.content.map(p => (p && p.text) || '').join('');
        if (data && data.usage) tmp.usage = makeUsage(data.usage, model);
        if (!tmp.content && !tmp.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      } else {
        await readStream(res, tmp, update);
        if (!tmp.content && !tmp.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      }
      m.verify.content = tmp.content; m.verify.reasoning = tmp.reasoning; m.verify.usage = tmp.usage;
      m.verify.pending = false; m.verify.error = null; m.verify.ts = Date.now();
      if (tmp.usage && tmp.usage.cost != null) logUsage(tmp.usage, model);
      toast('🔍 검산 완료', 1500);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        /* 닫기·모델 변경으로 취소 */
      } else if (verifyState && verifyState.msgId === msgId && verifyState.model === model) {
        m.verify.pending = false;
        if (err && err.name === 'ApiError' && (err.status === 401 || err.status === 403)) {
          m.verify.error = 'HTTP ' + err.status + ' — 이 API 키로는 ' + model + '을(를) 쓸 수 없어(모델 잠금/권한). 위에서 gpt-6.2-sol 검산을 고르거나 설정에서 키를 확인해줘.';
        } else {
          m.verify.error = describeError(err);
        }
        verifyState.error = m.verify.error;
      }
    } finally {
      if (verifyState && verifyState.ctrl === ctrl) verifyState.ctrl = null;
    }
    saveChats();
    if (verifyState && verifyState.msgId === msgId) renderVerifyModal();
    if (currentId === chat.id && !streaming) renderAll();
  }

  /* ───────────────────────── 사용량·비용 ───────────────────────── */
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

  function makeUsage(u, model) {
    if (!u || typeof u !== 'object') return null;
    let prompt = num(u.prompt_tokens != null ? u.prompt_tokens : u.input_tokens);
    const cacheRead = num(u.cache_read_input_tokens);
    let cached = num(
      (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) != null ? u.prompt_tokens_details.cached_tokens :
      (u.input_tokens_details && u.input_tokens_details.cached_tokens) != null ? u.input_tokens_details.cached_tokens :
      cacheRead
    );
    if (cacheRead && cacheRead > prompt) prompt = cacheRead; // Anthropic식(캐시 제외 입력) 보정
    const completion = num(u.completion_tokens != null ? u.completion_tokens : u.output_tokens);
    const reasoning = num(u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens);
    const total = num(u.total_tokens != null ? u.total_tokens : prompt + completion);
    const price = priceFor(model);
    let cost = null;
    if (price) {
      const uncached = Math.max(0, prompt - cached);
      cost = (uncached * price[0] + cached * price[0] * CACHE_RATE + completion * price[1]) / 1e6 * APIMASTER_FEE;
    }
    return { prompt, cached, completion, reasoning, total, cost };
  }

  function chatCost(chat) {
    let sum = 0, has = false;
    for (const m of chat.messages) {
      if (m.usage && m.usage.cost != null) { sum += m.usage.cost; has = true; }
    }
    return has ? sum : null;
  }

  /* ───────────────────────── 채팅 데이터 ───────────────────────── */
  function getCurrentChat() { return chats.find(c => c.id === currentId) || null; }

  function ensureChat() {
    let c = getCurrentChat();
    if (!c) {
      c = { id: uid(), title: '', subject: settings.subject, createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
      chats.push(c);
      currentId = c.id;
      try { localStorage.setItem(LS_CURRENT, c.id); } catch (e) { /* ignore */ }
    }
    return c;
  }
  function makeTitle(text, imgCount) {
    let t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) t = imgCount ? '사진 문제' : '새 대화';
    return t.length > 26 ? t.slice(0, 26) + '…' : t;
  }
  function timeLabel(ts) {
    const d = new Date(ts || Date.now());
    const now = new Date();
    const same = d.toDateString() === now.toDateString();
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (same) return hm;
    const y = d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '.' : '';
    return y + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
  }

  function imageLabelOf(m, i) {
    const arr = m && Array.isArray(m.imageLabels) ? m.imageLabels : null;
    const v = arr && arr[i];
    if (typeof v === 'string' && v.trim()) return v.trim();
    return IMAGE_LABELS[Math.min(i, IMAGE_LABELS.length - 1)] || '';
  }

  function buildApiMessages(chat, endIdx, useSearch, sysOverride, weakList) {
    const msgs = [];
    const rawMode = sysOverride == null && settings.detail === 'raw';   // v1.2.7 쌩(기본): 시스템 프롬프트 없음
    let sys = sysOverride != null ? sysOverride : systemPromptFor(settings.subject, settings.detail);
    if (sysOverride == null && !rawMode) sys = sys ? (sys + '\n\n' + GENERAL_PROMPT) : GENERAL_PROMPT;
    const search = sysOverride != null ? (useSearch === true) : (useSearch == null ? webSearchActive() : !!useSearch);
    if (search) {
      const sp = searchPromptFor(settings.subject);
      sys = sys ? (sys + '\n\n' + sp) : sp;
    }
    const wk = weaknessPromptFor(weakList || []);
    if (wk) sys = sys ? (sys + '\n\n' + wk) : wk;
    if (sys) msgs.push({ role: 'system', content: sys });
    const source = chat.messages.slice(0, endIdx == null ? chat.messages.length : endIdx);
    const history = source.filter(m => !m.error && (m.content || (m.images && m.images.length)));
    const slice = history.slice(-HISTORY_LIMIT);
    for (const m of slice) {
      if (m.role === 'user') {
        let text = m.content || '';
        const mp = m.mode && MODE_PROMPTS[m.mode];
        if (mp) text = (text ? text + '\n\n' : '') + mp;
        if (m.images && m.images.length) {
          const parts = [];
          if (text) parts.push({ type: 'text', text: text });
          m.images.forEach((url, i) => {
            const label = imageLabelOf(m, i);
            parts.push({ type: 'text', text: '[' + (label || ('사진 ' + (i + 1))) + ' 사진]' });
            parts.push({ type: 'image_url', image_url: { url: url, detail: 'high' } });
          });
          msgs.push({ role: 'user', content: parts });
        } else {
          msgs.push({ role: 'user', content: text });
        }
      } else if (m.role === 'assistant' && m.content) {
        msgs.push({ role: 'assistant', content: m.content });
      }
    }
    return msgs;
  }

  /* ───────────────────────── 웹검색 출처 · 렌더링 ───────────────────────── */
  function safeHttpUrl(u) {
    const s = String(u || '').trim();
    return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : '';
  }
  function urlHost(u) {
    try { return new URL(u).hostname.replace(/^www\./i, ''); } catch (e) { return ''; }
  }
  function cleanCitationTitle(t) {
    return String(t || '').replace(/\s+/g, ' ').trim();
  }
  // 어노테이션에서 url_citation을 모아 중복 URL은 하나로 합침 (title이 더 길면 갱신)
  function collectCitations(target, anns) {
    if (!target || !Array.isArray(anns)) return;
    for (const a of anns) {
      if (!a || typeof a !== 'object') continue;
      const type = String(a.type || '');
      if (type && type.indexOf('citation') === -1) continue;
      const c = (a.url_citation && typeof a.url_citation === 'object') ? a.url_citation : a;
      const url = safeHttpUrl(c.url || a.url);
      if (!url) continue;
      const title = cleanCitationTitle(c.title || a.title || '');
      if (!Array.isArray(target.citations)) target.citations = [];
      const hit = target.citations.find(x => x.url === url);
      if (hit) { if (title.length > (hit.title || '').length) hit.title = title; continue; }
      if (target.citations.length >= 12) continue;
      target.citations.push({ url: url, title: title });
    }
  }
  function sourcesHTML(cits) {
    const list = Array.isArray(cits) ? cits.filter(c => c && safeHttpUrl(c.url)) : [];
    if (!list.length) return '';
    const items = list.map((c, i) => {
      const url = safeHttpUrl(c.url);
      const host = urlHost(url) || '출처';
      const title = cleanCitationTitle(c.title);
      const sub = (title && title !== host && title.toLowerCase() !== host.toLowerCase() && title.indexOf('http') !== 0) ? title : '';
      return `<a class="src-chip" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(title || url)}">` +
        `<span class="src-num">${i + 1}</span>` +
        `<span class="src-body"><b>${esc(host)}</b>${sub ? `<em>${esc(sub)}</em>` : ''}</span>` +
        `<span class="src-go" aria-hidden="true">↗</span></a>`;
    }).join('');
    return `<div class="sources" aria-label="참고 출처"><div class="sources-head">🌐 참고 출처 <span class="src-count">${list.length}</span></div><div class="src-list">${items}</div></div>`;
  }

  /* ───────────────────────── 렌더링 ───────────────────────── */
  function userHTML(m) {
    const imgs = (m.images || []).map((u, i) => {
      const lb = imageLabelOf(m, i);
      return `<span class="bubble-img"><img src="${u}" alt="첨부 사진 ${i + 1}">${lb ? `<em class="img-label">${esc(lb)}</em>` : ''}</span>`;
    }).join('');
    const badges = [];
    if (m.mode && MODE_LABEL[m.mode]) badges.push(`<span class="mode-badge">${esc(MODE_LABEL[m.mode])}</span>`);
    if (m.weakUsed) badges.push(`<span class="mode-badge weak-badge" title="지난번에 “여기 헷갈려”로 저장한 함정을 이 질문에 반영했어">⚠️ 지난번 함정 ${Number(m.weakUsed)}개 반영</span>`);
    return `<div class="msg user" data-id="${esc(m.id)}"><div class="bubble">` +
      (imgs ? `<div class="bubble-images">${imgs}</div>` : '') +
      badges.join('') +
      `<div class="bubble-text">${esc(m.content || '')}</div></div></div>`;
  }

  function statsHTML(m) {
    const u = m.usage;
    if (!u) return m.error ? '' : '<span class="stats">토큰 정보 없음</span>';
    const parts = [`입력 <b>${fmtInt(u.prompt)}</b>`];
    if (u.cached) parts.push(`캐시 <b>${fmtInt(u.cached)}</b>`);
    if (u.reasoning) parts.push(`추론 <b>${fmtInt(u.reasoning)}</b>`);
    parts.push(`출력 <b>${fmtInt(u.completion)}</b>`);
    let cost = '';
    if (u.cost != null) cost = `<span class="cost" title="APIMaster 공개 단가 + default 그룹 5% 수수료 기준 추정 · 캐시 토큰은 입력가의 10% 적용">≈ ${fmtUsd(u.cost)}</span>`;
    // v1.2.7: APIMaster 실제 응답 메타 — 실제 모델·채널·fallback·실청구·도구 호출 횟수
    let bmeta = '';
    const b = m.billing;
    if (b) {
      const bits = [];
      if (b.channel_id != null) bits.push('ch#' + b.channel_id);
      if (b.fallback_used) bits.push('⚠ fallback');
      if (b.total_cost != null) bits.push('실청구 ' + fmtUsd(b.total_cost));
      if (b.rounds > 1) bits.push(b.rounds + '회 호출');
      const tip = 'APIMaster 실제 응답 메타 · 모델 ' + (b.model || m.model || '') + ' · 채널 #' + b.channel_id + ' · fallback ' + (b.fallback_used ? '예' : '아니오') + ' · 추론 ' + fmtInt(b.reasoning_tokens) + '토큰 · 실청구 ' + fmtUsd(b.total_cost);
      bmeta = `<span class="am-meta" title="${esc(tip)}">${esc(bits.join(' · '))}</span>`;
    }
    return `<span class="stats" title="total ${fmtInt(u.total)} tokens">${parts.join(' · ')}</span>${cost}${bmeta}`;
  }

  function toolLogHTML(tools) {
    if (!Array.isArray(tools) || !tools.length) return '';
    const rows = tools.map(t => {
      const res = t.ok ? esc(t.value) : ('오류: ' + esc(t.error || ''));
      return `<div class="tool-row"><span class="tool-name">🧮 ${esc(t.name === 'run_calculation' ? '계산 검산' : t.name)}</span>` +
        (t.expression ? `<code class="tool-expr">${esc(t.expression)}</code>` : '') +
        `<span class="tool-res">→ <b>${res}</b></span></div>`;
    }).join('');
    return `<div class="tool-log" aria-label="계산 검산 도구">${rows}</div>`;
  }

  function verifyHTML(m) {
    const v = m.verify;
    if (!v || !v.content) return '';
    const cost = (v.usage && v.usage.cost != null) ? ' · ≈ ' + fmtUsd(v.usage.cost) : '';
    return `<div class="verify-box"><div class="verify-head">🔍 다른 모델 검산 <span class="verify-model">${esc(v.model || '')}${cost}</span></div><div class="md">${renderMarkdown(v.content)}</div></div>`;
  }

  function assistantHTML(m, isStreaming, isLatest) {
    let body = '';
    if (m.tools && m.tools.length) body += toolLogHTML(m.tools);
    if (m.reasoning) {
      const open = isStreaming && !m.content ? ' open' : '';
      body += `<details class="think"${open}><summary>${isStreaming && !m.content ? '생각 중…' : '생각 과정'}</summary><pre>${esc(m.reasoning)}</pre></details>`;
    }
    if (m.content) {
      body += `<div class="md">${renderMarkdown(m.content)}</div>`;
    } else if (isStreaming) {
      body += `<div class="typing"><i></i><i></i><i></i><span>${m.reasoning ? '생각 중…' : '답변 준비 중…'}</span></div>`;
    }
    if (m.webSearchNote) {
      body += `<div class="msg-note ws-note">${esc(m.webSearchNote)}</div>`;
    }
    if (m.citations && m.citations.length) {
      body += sourcesHTML(m.citations);
    }
    if (!isStreaming && m.verify) body += verifyHTML(m);
    if (m.aborted) {
      body += `<div class="msg-note">중단됨${m.content ? ' · 여기까지 받은 내용은 저장돼 있어' : ''}</div>`;
    }
    if (m.error) {
      body += `<div class="msg-error">${esc(m.error)}${m.canRetry ? '<br><button class="retry-btn" data-retry="' + esc(m.id) + '">다시 시도</button>' : ''}</div>`;
    }
    if (m.finish === 'length' && !m.error) {
      body += `<div class="msg-note">최대 토큰에 걸려 답변이 잘렸어. 설정의 최대 토큰을 비우거나 늘려줘.</div>`;
    }
    const hasFoot = !!(m.content || m.usage);
    let foot = '';
    if (hasFoot) {
      const on = isBookmarked(m.id);
      let actions = '';
      if (!isStreaming) {
        actions += `<button class="foot-btn regen-btn" data-regen="${esc(m.id)}" title="지금 선택한 모델·추론으로 다시 풀기" aria-label="다시 풀기">↻ 다시 풀기</button>`;
        if (isLatest && m.content && !m.error) {
          const hasCmp = !!(m.compare && m.compare.content && !m.compare.pending);
          actions += `<button class="foot-btn cmp-btn${hasCmp ? ' on' : ''}" data-compare="${esc(m.id)}" title="다른 모델 답변과 나란히 비교" aria-label="2모델 비교">⚖ 비교</button>`;
        }
        actions += `<button class="foot-btn bm-btn${on ? ' on' : ''}" data-bookmark="${esc(m.id)}" title="${on ? '북마크 해제' : '오답노트에 저장'}" aria-label="북마크">${on ? '★' : '☆'}</button>`;
      }
      actions += `<button class="foot-btn copy-btn" data-copy="${esc(m.id)}">복사</button>`;
      foot = `<div class="msg-foot">${statsHTML(m)}<span class="foot-actions">${actions}</span></div>`;
    }
    const tagText = (m.model || '') + (m.effort && m.effort !== 'none' ? ' · ' + m.effort : '') + (m.webSearch ? ' · 🌐 웹검색' : '');
    const tag = `<span class="model-tag">${esc(tagText)}</span>`;
    return `<div class="msg assistant" data-id="${esc(m.id)}">${tag}<div class="bubble">${body}${foot}</div></div>`;
  }

  function updateHeader() {
    const chat = getCurrentChat();
    chatTitleEl.textContent = (chat && chat.title) ? chat.title : 'CPA 풀이';
    let meta = '비용 보기';
    let hasCost = false;
    if (chat) {
      const c = chatCost(chat);
      if (c != null && c > 0) { meta = '이 대화 ≈ ' + fmtUsd(c); hasCost = true; }
    }
    const today = todaySpend();
    if (today > 0 && hasCost) meta += ' · 오늘 ≈ ' + fmtUsd(today);
    else if (!hasCost && today > 0) meta = '오늘 ≈ ' + fmtUsd(today);
    chatMetaEl.textContent = meta;
  }

  function renderAll() {
    const chat = getCurrentChat();
    const isEmpty = !chat || chat.messages.length === 0;
    welcomeEl.hidden = !isEmpty;
    keyCard.hidden = !!settings.apiKey;
    if (isEmpty) {
      messagesEl.innerHTML = '';
    } else {
      const liveId = streaming && streaming.chatId === chat.id ? streaming.msgId : null;
      const lastId = chat.messages[chat.messages.length - 1] ? chat.messages[chat.messages.length - 1].id : null;
      messagesEl.innerHTML = chat.messages.map(m =>
        m.role === 'user' ? userHTML(m) : assistantHTML(m, !!(liveId && liveId === m.id), !liveId && m.id === lastId)
      ).join('');
      // 최신 답변 아래 원탭 후속 질문 칩
      const last = chat.messages[chat.messages.length - 1];
      if (last && last.role === 'assistant' && last.content && !last.error && !liveId) {
        const node = messagesEl.querySelector('.msg[data-id="' + last.id + '"]');
        if (node) {
          const fu = document.createElement('div');
          fu.className = 'followups';
          fu.innerHTML = FOLLOWUPS.map(f => `<button class="fu-chip" type="button" data-followup="${esc(f.text)}">${esc(f.label)}</button>`).join('');
          node.appendChild(fu);
          const rf = document.createElement('div');
          rf.className = 'followups reframe-row';
          rf.innerHTML = '<span class="reframe-lead">안 와닿아?</span>' + REFRAME_CHIPS.map(c => `<button class="fu-chip reframe-chip" type="button" data-followup="${esc(c.text)}">${esc(c.label)}</button>`).join('');
          node.appendChild(rf);
          const vr = document.createElement('div');
          vr.className = 'followups verify-row';
          vr.innerHTML = `<button class="fu-chip verify-chip" type="button" data-verify="${esc(last.id)}">🔍 검산</button><span class="verify-hint">${esc(verifyHintFor(last))}</span>`;
          node.appendChild(vr);
        }
      }
      decorateSteps(messagesEl);
      fitDisplayMath(messagesEl);
    }
    renderChips();
    renderSubject();
    renderModes();
    updateHeader();
    updateSendBtn();
  }

  function isNearBottom() {
    return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 140;
  }
  function scrollBottom(force) {
    if (force) stickBottom = true;
    requestAnimationFrame(() => {
      if (!stickBottom) return;
      chatScroll.style.scrollBehavior = 'auto';
      chatScroll.scrollTop = chatScroll.scrollHeight;
    });
  }

  function updateStreamingMessage(chat, asst, final) {
    if (currentId === chat.id) {
      const node = messagesEl.querySelector('.msg[data-id="' + asst.id + '"]');
      if (node) {
        const tmp = document.createElement('div');
        tmp.innerHTML = assistantHTML(asst, !final);
        const fresh = tmp.firstElementChild;
        if (fresh) { node.replaceWith(fresh); if (final) decorateSteps(fresh); fitDisplayMath(fresh); scrollBottom(false); }
      }
    }
    const now = Date.now();
    if (final || now - lastStreamSave > 1500) {
      lastStreamSave = now;
      saveChats();
    }
  }

  /* ───────────────────────── 입력·첨부 ───────────────────────── */
  function autoGrow() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 132) + 'px';
  }
  function updateSendBtn() {
    if (streaming) {
      btnSend.classList.add('streaming');
      btnSend.disabled = false;
      btnSend.title = '멈추기';
      btnSend.setAttribute('aria-label', '멈추기');
      return;
    }
    btnSend.classList.remove('streaming');
    btnSend.title = '보내기';
    btnSend.setAttribute('aria-label', '보내기');
    btnSend.disabled = !(inputEl.value.trim() || pendingImages.length);
  }
  function renderAttachments() {
    if (!pendingImages.length) {
      attachRow.hidden = true; attachRow.innerHTML = '';
      if (enhanceBar) enhanceBar.hidden = true;
      return;
    }
    attachRow.hidden = false;
    attachRow.innerHTML = pendingImages.map((it, i) =>
      `<div class="attach-item" data-mode="${it.mode}" data-label-idx="${i}">` +
      `<img src="${it.url}" alt="${esc(it.label || ('첨부 ' + (i + 1)))} 사진" data-crop="${i}" title="눌러서 문제 부분만 자르기">` +
      `<button class="att-label" type="button" data-label="${i}" title="탭하면 라벨 바뀜 (문제→내 풀이→해답→참고)">${esc(it.label || IMAGE_LABELS[Math.min(i, IMAGE_LABELS.length - 1)])}</button>` +
      `<button class="att-rot" type="button" data-rot="${i}" aria-label="이 사진 90도 회전" title="90° 회전">⟳</button>` +
      `<button class="att-rm" type="button" data-rm="${i}" aria-label="사진 빼기">✕</button></div>`
    ).join('');
    if (enhanceBar) {
      enhanceBar.hidden = false;
      const last = pendingImages[pendingImages.length - 1];
      const m = last.mode;
      enhanceBarSeg.querySelectorAll('button').forEach(b => {
        const on = b.dataset.emode === m;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      enhanceRot.title = '마지막 사진 90° 회전';
    }
  }
  function nextImageLabel() {
    const used = pendingImages.map(it => it.label);
    for (const lb of IMAGE_LABELS) if (used.indexOf(lb) === -1) return lb;
    return IMAGE_LABELS[IMAGE_LABELS.length - 1];
  }
  // 사진별(또는 전체 중 지정한 한 장만) 90° 회전
  async function rotatePendingAt(idx) {
    if (rotateBusy || !pendingImages[idx]) return;
    rotateBusy = true;
    try {
      const entry = pendingImages[idx];
      const r = await rotateDataUrl(entry.url, 90);
      entry.url = r.dataUrl; entry.width = r.width; entry.height = r.height;
      entry.rot = (entry.rot + 90) % 360;
      renderAttachments();
      persistPendingNow();
      toast((entry.label ? entry.label + ' 사진 ' : '') + '90° 회전했어', 1200);
    } catch (e) {
      toast('회전에 실패했어', 1600);
    } finally { rotateBusy = false; }
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('사진을 열지 못했어'));
      img.src = url;
    });
  }
  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error('사진을 읽지 못했어'));
      fr.readAsDataURL(blob);
    });
  }

  /* ───────────────────────── 사진 자동 선명화 (v1.2.1 → v1.2.4 강화) ─────────────────────────
   * 순수 JS Canvas 픽셀 연산만 사용 (외부 라이브러리 0개)
   *  1) 오토 레벨: 채널별 하위 1% ~ 상위 99% 를 0~255 로 펼쳐 어두운 조명·노란 형광등·그림자 보정
   *  2) 국소 대비(CLAHE 스타일 clarity): 큰 반지름 박스 블러 국소 평균과의 차이를 완만하게 보강 → 연한 글씨·표 경계선이 살아남
   *  3) 언샤프 마스크: 휘도 3×3 가우시안 블러 기반 샤프닝 (임계값으로 노이즈 과증폭 방지) — v1.2.4에서 강도 상향
   *  4) 흑백 스캔(scan): 오츠(Otsu) 임계 + 부드러운 이진화, 그림·도표 보존(graphic): 색·회색조 유지 + 완만한 대비/샤프닝
   *  5) 해상도: 긴 변 최대 2048px 유지, JPEG 0.92
   */
  function normalizeEnhanceMode(m) {
    return (m === 'scan' || m === 'graphic' || m === 'off') ? m : 'auto';
  }
  function clampByte(v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }

  // 1) 오토 레벨(퍼센타일 스트레치) — 1% / 99% 히스토그램 백분위를 0 / 255로
  //    lumOut을 주면 레벨 적용과 동시에 휘도 배열도 채운다 (다음 언샤프 단계에서 재사용)
  function applyAutoLevels(data, lumOut) {
    const histR = new Uint32Array(256), histG = new Uint32Array(256), histB = new Uint32Array(256);
    const n = data.length >> 2;
    const stepPx = n > 1800000 ? 2 : 1; // 아주 큰 사진만 2px 간격 샘플
    let cnt = 0;
    for (let i = 0; i < data.length; i += 4 * stepPx) {
      histR[data[i]]++; histG[data[i + 1]]++; histB[data[i + 2]]++; cnt++;
    }
    const hists = [histR, histG, histB];
    const luts = [];
    for (let c = 0; c < 3; c++) {
      const h = hists[c];
      const loTarget = cnt * 0.01, hiTarget = cnt * 0.99;
      let acc = 0, lo = 0, hi = 255;
      for (let v = 0; v < 256; v++) { acc += h[v]; if (acc >= loTarget) { lo = v; break; } }
      acc = 0;
      for (let v = 0; v < 256; v++) { acc += h[v]; if (acc >= hiTarget) { hi = v; break; } }
      if (hi - lo < 12) { lo = 0; hi = 255; } // 이미 전 범위이거나 거의 단색이면 손대지 않음
      else { lo = Math.max(0, lo - 1); hi = Math.min(255, hi + 1); }
      const range = Math.max(1, hi - lo);
      const lut = new Uint8Array(256);
      for (let v = 0; v < 256; v++) lut[v] = clampByte(Math.round((v - lo) * 255 / range));
      luts.push(lut);
    }
    const lr = luts[0], lg = luts[1], lb = luts[2];
    if (lumOut) {
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        const r = lr[data[i]], g = lg[data[i + 1]], b = lb[data[i + 2]];
        data[i] = r; data[i + 1] = g; data[i + 2] = b;
        lumOut[p] = (r * 77 + g * 150 + b * 29 + 128) >> 8;
      }
    } else {
      for (let i = 0; i < data.length; i += 4) {
        data[i] = lr[data[i]]; data[i + 1] = lg[data[i + 1]]; data[i + 2] = lb[data[i + 2]];
      }
    }
  }

  // 2-0) 국소 대비(clarity) — 큰 반지름 박스 평균과의 차이를 완만하게 보강해 연한 글씨·도표 경계선을 살린다
  function fillLuma(data, lum) {
    for (let p = 0, i = 0, n = data.length >> 2; p < n; p++, i += 4) {
      lum[p] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29 + 128) >> 8;
    }
  }
  function localMeanLuma(lum, w, h, radius) {
    const n = w * h;
    const tmp = new Float32Array(n), out = new Float32Array(n);
    const win = radius * 2 + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = 0;
      for (let x = -radius; x <= radius; x++) acc += lum[row + Math.max(0, Math.min(w - 1, x))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc / win;
        acc += lum[row + Math.min(w - 1, x + radius + 1)] - lum[row + Math.max(0, x - radius)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -radius; y <= radius; y++) acc += tmp[Math.max(0, Math.min(h - 1, y)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc / win;
        acc += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x];
      }
    }
    return out;
  }
  function applyLocalContrastLuma(data, w, h, amount, lum) {
    const n = w * h;
    if (n < 400 || !(amount > 0)) return;
    const radius = Math.max(4, Math.round(Math.min(w, h) / 48));
    const mean = localMeanLuma(lum, w, h, radius);
    const cap = 40;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      let d = (lum[p] - mean[p]) * amount;
      if (d > cap) d = cap; else if (d < -cap) d = -cap;
      if (d > -0.5 && d < 0.5) continue;
      const dd = Math.round(d);
      data[i] = clampByte(data[i] + dd); data[i + 1] = clampByte(data[i + 1] + dd); data[i + 2] = clampByte(data[i + 2] + dd);
    }
  }

  // 2) 언샤프 마스크 — 휘도 채널의 3×3 가우시안 [1 2 1; 2 4 2; 1 2 1]/16 블러와의 차이를 보정
  function applyUnsharpMaskLuma(data, w, h, amount, threshold, lumIn) {
    const n = w * h;
    if (n < 9) return;
    const lum = lumIn || new Uint8Array(n);
    const blur = new Uint8Array(n);
    if (!lumIn) {
      for (let p = 0, i = 0; p < n; p++, i += 4) {
        lum[p] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29 + 128) >> 8;
      }
    }
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        blur[p] = (lum[p - w - 1] + 2 * lum[p - w] + lum[p - w + 1] +
                   2 * lum[p - 1] + 4 * lum[p] + 2 * lum[p + 1] +
                   lum[p + w - 1] + 2 * lum[p + w] + lum[p + w + 1] + 8) >> 4;
      }
    }
    // 가장자리 1px은 블러 = 원본 (차이 0 → 그대로)
    for (let x = 0; x < w; x++) { blur[x] = lum[x]; blur[(h - 1) * w + x] = lum[(h - 1) * w + x]; }
    for (let y = 0; y < h; y++) { blur[y * w] = lum[y * w]; blur[y * w + w - 1] = lum[y * w + w - 1]; }
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      let d = lum[p] - blur[p];
      if (d > threshold) d -= threshold;
      else if (d < -threshold) d += threshold;
      else continue; // 미세한 노이즈는 그대로 둠
      let delta = (d * amount) | 0;
      if (delta > 48) delta = 48; else if (delta < -48) delta = -48;
      data[i] = data[i] + delta; data[i + 1] = data[i + 1] + delta; data[i + 2] = data[i + 2] + delta;
    }
  }

  // 3-0) 조명 펑탄화(흑백 스캔용): 블록별 종이 밝기를 추정해 그림자·그라디언트를 나눗셈으로 제거
  function flattenIlluminationGray(data, w, h) {
    const block = Math.max(10, Math.round(Math.min(w, h) / 60)); // 1200×1600 → 20px: 그림자 기울기를 쫓아감
    const bw = Math.ceil(w / block), bh = Math.ceil(h / block);
    const grid = new Float32Array(bw * bh);
    for (let by = 0; by < bh; by++) {
      const y0 = by * block, y1 = Math.min(h, y0 + block);
      for (let bx = 0; bx < bw; bx++) {
        const x0 = bx * block, x1 = Math.min(w, x0 + block);
        let sum = 0, mx = 0, cnt = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * w + x) * 4;
            const l = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
            sum += l; if (l > mx) mx = l; cnt++;
          }
        }
        const mean = sum / Math.max(1, cnt);
        const mid = (mean + mx) / 2; // 종이(밝은 쪽) 픽셀만 골라 평균
        let psum = 0, pcnt = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * w + x) * 4;
            const l = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
            if (l >= mid) { psum += l; pcnt++; }
          }
        }
        grid[by * bw + bx] = Math.max(8, pcnt ? psum / pcnt : mean);
      }
    }
    // 블록 격자 3×3 가우시안 스무딩
    const sm = new Float32Array(bw * bh);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let acc = 0, wsum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = by + dy; if (yy < 0 || yy >= bh) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = bx + dx; if (xx < 0 || xx >= bw) continue;
            const wt = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
            acc += grid[yy * bw + xx] * wt; wsum += wt;
          }
        }
        sm[by * bw + bx] = acc / wsum;
      }
    }
    // 픽셀별 바이리니어 보간 배경으로 나눗셈 → 0~255 정규화 그레이스케일
    for (let y = 0; y < h; y++) {
      const fy = (y + 0.5) / block - 0.5;
      const gy0 = Math.max(0, Math.min(bh - 1, Math.floor(fy)));
      const gy1 = Math.min(bh - 1, gy0 + 1);
      const ty = Math.max(0, Math.min(1, fy - gy0));
      for (let x = 0; x < w; x++) {
        const fx = (x + 0.5) / block - 0.5;
        const gx0 = Math.max(0, Math.min(bw - 1, Math.floor(fx)));
        const gx1 = Math.min(bw - 1, gx0 + 1);
        const tx = Math.max(0, Math.min(1, fx - gx0));
        const b00 = sm[gy0 * bw + gx0], b10 = sm[gy0 * bw + gx1], b01 = sm[gy1 * bw + gx0], b11 = sm[gy1 * bw + gx1];
        const bg = (b00 * (1 - tx) + b10 * tx) * (1 - ty) + (b01 * (1 - tx) + b11 * tx) * ty;
        const i = (y * w + x) * 4;
        const l = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
        const v = clampByte(Math.round(255 * l / Math.max(8, bg)));
        data[i] = v; data[i + 1] = v; data[i + 2] = v;
      }
    }
  }

  // 가벼운 3×3 박스 블러 2회 (스캔 모드 노이즈 억제, 그레이스케일) — 노이즈 표준편차를 약 1/9로
  function boxBlurGray(data, w, h) {
    const n = w * h;
    const src = new Uint8Array(n);
    for (let p = 0, i = 0; p < n; p++, i += 4) src[p] = data[i];
    for (let pass = 0; pass < 2; pass++) {
      for (let p = 0, i = 0; p < n; p++, i += 4) src[p] = data[i];
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const p = row + x;
          const v = ((src[p - w - 1] + src[p - w] + src[p - w + 1] + src[p - 1] + src[p] + src[p + 1] + src[p + w - 1] + src[p + w] + src[p + w + 1] + 4) / 9) | 0;
          const i = p * 4;
          data[i] = v; data[i + 1] = v; data[i + 2] = v;
        }
      }
      // 가장자리 1px은 바로 안쪽 픽셀 값으로 (가장자리 노이즈 제거)
      for (let x = 0; x < w; x++) {
        const top = (w + x) * 4, bot = ((h - 2) * w + x) * 4;
        data[x * 4] = data[top]; data[x * 4 + 1] = data[top + 1]; data[x * 4 + 2] = data[top + 2];
        const bl = ((h - 1) * w + x) * 4;
        data[bl] = data[bot]; data[bl + 1] = data[bot + 1]; data[bl + 2] = data[bot + 2];
      }
      for (let y = 0; y < h; y++) {
        const l = (y * w) * 4, l2 = (y * w + 1) * 4, r = (y * w + w - 1) * 4, r2 = (y * w + w - 2) * 4;
        data[l] = data[l2]; data[l + 1] = data[l2 + 1]; data[l + 2] = data[l2 + 2];
        data[r] = data[r2]; data[r + 1] = data[r2 + 1]; data[r + 2] = data[r2 + 2];
      }
    }
  }

  // 3) 흑백 스캔 — 오츠 임계값 + 소프트 이진화 (배경 흰색, 글씨 진한 검정)
  function applyScanLook(data) {
    const n = data.length >> 2;
    const hist = new Uint32Array(256);
    for (let i = 0; i < data.length; i += 4) {
      hist[(data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29 + 128) >> 8]++;
    }
    let sum = 0;
    for (let v = 0; v < 256; v++) sum += v * hist[v];
    let sumB = 0, wB = 0, best = -1, thr = 128;
    for (let v = 0; v < 256; v++) {
      wB += hist[v];
      if (!wB) continue;
      const wF = n - wB;
      if (!wF) break;
      sumB += v * hist[v];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = v; }
    }
    if (thr < 48) thr = 128; // 임계가 한쪽으로 쏠리면 기본값
    const soft = 24, loT = thr - soft, hiT = thr + soft;
    const INK = 26;
    for (let i = 0; i < data.length; i += 4) {
      const y = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29 + 128) >> 8;
      let v;
      if (y >= hiT) v = 255;
      else if (y <= loT) v = INK;
      else v = Math.round(255 - (255 - INK) * (y - loT) / (2 * soft));
      data[i] = v; data[i + 1] = v; data[i + 2] = v;
    }
  }

  // 스캔 결과 고립된 점(소금·후추 노이즈) 제거 — 주변 8픽셀에 같은 색이 1개 이하인 픽셀만 뒤집기
  function despeckleScan(data, w, h) {
    const n = w * h;
    const ink = new Uint8Array(n);
    for (let p = 0, i = 0; p < n; p++, i += 4) ink[p] = data[i] < 128 ? 1 : 0;
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        const nb = ink[p - 1] + ink[p + 1] + ink[p - w] + ink[p + w] + ink[p - w - 1] + ink[p - w + 1] + ink[p + w - 1] + ink[p + w + 1];
        if (ink[p] === 1 && nb <= 1) {
          data[p * 4] = 255; data[p * 4 + 1] = 255; data[p * 4 + 2] = 255;
        } else if (ink[p] === 0 && nb >= 7) {
          data[p * 4] = 26; data[p * 4 + 1] = 26; data[p * 4 + 2] = 26;
        }
      }
    }
  }

  function enhanceImageData(imageData, mode) {
    const data = imageData.data, w = imageData.width, h = imageData.height;
    const m = normalizeEnhanceMode(mode);
    if (m === 'off') return imageData;
    const lum = new Uint8Array(w * h);
    if (m === 'scan') {
      flattenIlluminationGray(data, w, h); // 그림자·그라디언트 평탄화
      boxBlurGray(data, w, h);            // 노이즈 억제
      applyAutoLevels(data, lum);
      applyLocalContrastLuma(data, w, h, 0.2, lum);
      fillLuma(data, lum);
      applyUnsharpMaskLuma(data, w, h, 0.75, 2, lum);
      applyScanLook(data);
      despeckleScan(data, w, h);
      return imageData;
    }
    applyAutoLevels(data, lum);
    if (m === 'graphic') {
      // 그림·도표 보존: 색·회색조 원본 유지, 국소 대비·샤프닝은 완만하게
      applyLocalContrastLuma(data, w, h, 0.22, lum);
      fillLuma(data, lum);
      applyUnsharpMaskLuma(data, w, h, 0.45, 4, lum);
      return imageData;
    }
    // 자동 선명 (v1.2.4): 국소 대비 + 강한 언샤프 — 작은 글씨·회계 표 경계선 보존
    applyLocalContrastLuma(data, w, h, 0.34, lum);
    fillLuma(data, lum);
    applyUnsharpMaskLuma(data, w, h, 0.95, 2, lum);
    return imageData;
  }

  // 문서 사진 자동 선명화: 긴 변 2048px 로 맞춰 캔버스에 그린 뒤 모드별 보정 → JPEG 0.92 dataURL
  async function enhanceDocumentImage(source, mode) {
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    let img = source;
    if (typeof source === 'string') img = await loadImage(source);
    if (!img) throw new Error('사진을 읽지 못했어');
    const w0 = img.naturalWidth || img.width || 0;
    const h0 = img.naturalHeight || img.height || 0;
    if (!w0 || !h0) throw new Error('사진 크기를 읽지 못했어');
    const m = normalizeEnhanceMode(mode);
    let c, ctx;
    if (img.tagName === 'CANVAS' && Math.max(w0, h0) <= MAX_IMAGE_SIDE) {
      // 이미 1800px 이하 캔버스면 그대로 재사용 (복사 한 번 절약)
      c = img;
      ctx = c.getContext('2d');
    } else {
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w0, h0));
      const w = Math.max(1, Math.round(w0 * scale));
      const h = Math.max(1, Math.round(h0 * scale));
      c = document.createElement('canvas');
      c.width = w; c.height = h;
      ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
    }
    if (m !== 'off') {
      const idata = ctx.getImageData(0, 0, c.width, c.height);
      enhanceImageData(idata, m);
      ctx.putImageData(idata, 0, 0);
    }
    const dataUrl = c.toDataURL('image/jpeg', ENHANCE_QUALITY);
    const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    return { dataUrl: dataUrl, width: c.width, height: c.height, mode: m, ms: Math.round((t1 - t0) * 10) / 10 };
  }

  // 비율 유지 리사이즈 캔버스 + JPEG dataURL (보정 전 베이스)
  function resizedJpegDataUrl(source, w0, h0, quality) {
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    return { dataUrl: c.toDataURL('image/jpeg', quality), width: w, height: h, canvas: c };
  }

  async function rotateDataUrl(dataUrl, deg) {
    const img = await loadImage(dataUrl);
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    const swap = (deg % 180) !== 0;
    const c = document.createElement('canvas');
    c.width = swap ? ih : iw;
    c.height = swap ? iw : ih;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(deg * Math.PI / 180);
    ctx.drawImage(img, -iw / 2, -ih / 2);
    return { dataUrl: c.toDataURL('image/jpeg', ENHANCE_QUALITY), width: c.width, height: c.height };
  }

  async function fileToBaseDataURL(file) {
    if (!file || !/^image\//.test(file.type || '')) throw new Error('이미지 파일만 넣을 수 있어');
    if (file.size > 25 * 1024 * 1024) throw new Error('사진이 너무 커 (최대 25MB)');
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const w0 = img.naturalWidth || img.width;
      const h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) throw new Error('사진 크기를 읽지 못했어');
      const mode = normalizeEnhanceMode(settings.enhance);
      // 보정 끄기 + 작은 원본 파일은 재압축 없이 그대로
      if (mode === 'off' && Math.max(w0, h0) <= MAX_IMAGE_SIDE && file.size <= 500 * 1024 && /^image\/(png|jpeg|webp)$/.test(file.type)) {
        return { dataUrl: await blobToDataURL(file), width: w0, height: h0, canvas: null };
      }
      return resizedJpegDataUrl(img, w0, h0, BASE_QUALITY);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // 첨부 항목 1장 = { base(보정 전 리사이즈 원본), mode, rot, url(보정·회전 후 실제 전송본) }
  // sourceCanvas가 있으면 베이스 dataURL을 다시 디코딩하지 않고 바로 그 캔버스로 보정한다.
  async function createPendingEntry(baseDataUrl, width, height, mode, sourceCanvas) {
    const m = normalizeEnhanceMode(mode === undefined ? settings.enhance : mode);
    const entry = { id: uid(), base: baseDataUrl, baseW: width, baseH: height, mode: m, rot: 0, url: baseDataUrl, width: width, height: height, ms: 0 };
    if (m !== 'off') {
      const src = sourceCanvas || await loadImage(baseDataUrl);
      const r = await enhanceDocumentImage(src, m);
      entry.url = r.dataUrl; entry.width = r.width; entry.height = r.height; entry.ms = r.ms;
    }
    return entry;
  }

  async function rederivePendingEntry(entry) {
    if (entry.mode === 'off') {
      entry.url = entry.base; entry.width = entry.baseW; entry.height = entry.baseH; entry.ms = 0;
    } else {
      const img = await loadImage(entry.base);
      const r = await enhanceDocumentImage(img, entry.mode);
      entry.url = r.dataUrl; entry.width = r.width; entry.height = r.height; entry.ms = r.ms;
    }
    if (entry.rot) {
      const rr = await rotateDataUrl(entry.url, entry.rot);
      entry.url = rr.dataUrl; entry.width = rr.width; entry.height = rr.height;
    }
    return entry;
  }

  // 미리보기 칩의 모드 전환: 대기 중인 사진 모두에 적용
  async function setPendingModeAll(mode) {
    const m = normalizeEnhanceMode(mode);
    if (enhanceBusy || !pendingImages.length) return;
    enhanceBusy = true;
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    try {
      for (const entry of pendingImages) {
        entry.mode = m;
        await rederivePendingEntry(entry);
      }
      renderAttachments();
      persistPendingNow();
      const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const label = m === 'scan' ? '흑백 스캔' : (m === 'off' ? '원본' : '선명화 ON');
      toast(label + ' 적용 · ' + (Math.round(t1 - t0) / 1000).toFixed(2) + '초', 1500);
    } catch (e) {
      toast(e.message || '사진 보정에 실패했어', 1800);
    } finally { enhanceBusy = false; }
  }

  // 마지막 사진 90° 회전 (시계 방향) — 보정된 현재 사진을 그대로 돌려 빠르게
  async function rotateLastPending() {
    if (rotateBusy || !pendingImages.length) return;
    rotateBusy = true;
    try {
      const entry = pendingImages[pendingImages.length - 1];
      const r = await rotateDataUrl(entry.url, 90);
      entry.url = r.dataUrl; entry.width = r.width; entry.height = r.height;
      entry.rot = (entry.rot + 90) % 360;
      renderAttachments();
      persistPendingNow();
      toast('90° 회전했어', 1200);
    } catch (e) {
      toast('회전에 실패했어', 1600);
    } finally { rotateBusy = false; }
  }

  async function addImageFiles(fileList) {
    const files = Array.from(fileList || []);
    const room = MAX_IMAGES - pendingImages.length;
    if (room <= 0) { toast('사진은 한 번에 최대 ' + MAX_IMAGES + '장까지'); return; }
    if (files.length > room) toast('사진은 최대 ' + MAX_IMAGES + '장까지라 ' + room + '장만 넣었어');
    for (const f of files.slice(0, room)) {
      try {
        const base = await fileToBaseDataURL(f);
        const entry = await createPendingEntry(base.dataUrl, base.width, base.height, normalizeEnhanceMode(settings.enhance), base.canvas);
        entry.label = nextImageLabel();
        pendingImages.push(entry);
      } catch (e) {
        toast(e.message || '사진을 넣지 못했어');
      }
    }
    renderAttachments();
    updateSendBtn();
    persistPendingNow();
  }

  /* ───────────────────────── 사진 자르기 (문제 영역만) ───────────────────────── */
  function openCrop(idx) {
    const src = pendingImages[idx] && pendingImages[idx].url;
    if (!src) return;
    cropModal.hidden = false;
    loadImage(src).then(img => {
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      if (!iw || !ih) { closeCrop(); toast('사진 크기를 읽지 못했어'); return; }
      const maxW = Math.max(120, cropStage.clientWidth - 4);
      const maxH = Math.max(120, cropStage.clientHeight - 4);
      const scale = Math.min(maxW / iw, maxH / ih, 1);
      const dispW = Math.max(1, Math.round(iw * scale));
      const dispH = Math.max(1, Math.round(ih * scale));
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      cropCanvas.width = Math.round(dispW * dpr);
      cropCanvas.height = Math.round(dispH * dpr);
      cropCanvas.style.width = dispW + 'px';
      cropCanvas.style.height = dispH + 'px';
      crop = { idx: idx, img: img, iw: iw, ih: ih, dispW: dispW, dispH: dispH, dpr: dpr, rect: { x: 0, y: 0, w: dispW, h: dispH }, drag: null };
      drawCrop();
    }).catch(() => { closeCrop(); toast('사진을 열지 못했어'); });
  }

  function closeCrop() {
    crop = null;
    cropModal.hidden = true;
    const ctx = cropCanvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);
  }

  function drawCrop() {
    if (!crop) return;
    const img = crop.img, dispW = crop.dispW, dispH = crop.dispH, dpr = crop.dpr, r = crop.rect;
    const ctx = cropCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, dispW, dispH);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dispW, dispH);
    ctx.drawImage(img, 0, 0, dispW, dispH);
    // 선택 밖 어둡게
    ctx.fillStyle = 'rgba(12, 13, 32, .58)';
    if (r.y > 0) ctx.fillRect(0, 0, dispW, r.y);
    if (r.y + r.h < dispH) ctx.fillRect(0, r.y + r.h, dispW, dispH - r.y - r.h);
    if (r.x > 0) ctx.fillRect(0, r.y, r.x, r.h);
    if (r.x + r.w < dispW) ctx.fillRect(r.x + r.w, r.y, dispW - r.x - r.w, r.h);
    // 삼분할 가이드 + 테두리
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, .55)';
    for (let i = 1; i <= 2; i++) {
      ctx.beginPath(); ctx.moveTo(r.x + r.w * i / 3, r.y); ctx.lineTo(r.x + r.w * i / 3, r.y + r.h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(r.x, r.y + r.h * i / 3); ctx.lineTo(r.x + r.w, r.y + r.h * i / 3); ctx.stroke();
    }
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#9a8bf5';
    ctx.strokeRect(r.x + 1, r.y + 1, Math.max(0, r.w - 2), Math.max(0, r.h - 2));
    // 모서리 핸들
    const corners = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]];
    for (const c of corners) {
      ctx.beginPath(); ctx.arc(c[0], c[1], 10, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#6c63e8';
      ctx.stroke();
    }
  }

  function cropPos(e) {
    const r = cropCanvas.getBoundingClientRect();
    const sx = crop.dispW / (r.width || crop.dispW);
    const sy = crop.dispH / (r.height || crop.dispH);
    return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
  }

  function cropPointerDown(e) {
    if (!crop) return;
    e.preventDefault();
    try { cropCanvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const p = cropPos(e);
    const r = crop.rect;
    const hit = 28;
    const near = (cx, cy) => Math.abs(p.x - cx) <= hit && Math.abs(p.y - cy) <= hit;
    let mode = 'new', corner = null;
    if (near(r.x, r.y)) { mode = 'resize'; corner = 'nw'; }
    else if (near(r.x + r.w, r.y)) { mode = 'resize'; corner = 'ne'; }
    else if (near(r.x, r.y + r.h)) { mode = 'resize'; corner = 'sw'; }
    else if (near(r.x + r.w, r.y + r.h)) { mode = 'resize'; corner = 'se'; }
    else if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) { mode = 'move'; }
    crop.drag = { mode: mode, corner: corner, start: p, orig: { x: r.x, y: r.y, w: r.w, h: r.h } };
    if (mode === 'new') {
      const x = Math.max(0, Math.min(crop.dispW, p.x));
      const y = Math.max(0, Math.min(crop.dispH, p.y));
      crop.rect = { x: x, y: y, w: 1, h: 1 };
    }
  }

  function cropPointerMove(e) {
    if (!crop || !crop.drag) return;
    e.preventDefault();
    const p = cropPos(e);
    const d = crop.drag, o = d.orig;
    const MIN = 36;
    if (d.mode === 'move') {
      let nx = o.x + (p.x - d.start.x);
      let ny = o.y + (p.y - d.start.y);
      nx = Math.max(0, Math.min(crop.dispW - o.w, nx));
      ny = Math.max(0, Math.min(crop.dispH - o.h, ny));
      crop.rect = { x: nx, y: ny, w: o.w, h: o.h };
    } else if (d.mode === 'resize') {
      let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h;
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      if (d.corner.indexOf('w') !== -1) x1 = Math.max(0, Math.min(x2 - MIN, o.x + dx));
      if (d.corner.indexOf('e') !== -1) x2 = Math.min(crop.dispW, Math.max(x1 + MIN, o.x + o.w + dx));
      if (d.corner.indexOf('n') !== -1) y1 = Math.max(0, Math.min(y2 - MIN, o.y + dy));
      if (d.corner.indexOf('s') !== -1) y2 = Math.min(crop.dispH, Math.max(y1 + MIN, o.y + o.h + dy));
      crop.rect = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    } else if (d.mode === 'new') {
      const x1 = Math.max(0, Math.min(d.start.x, p.x));
      const y1 = Math.max(0, Math.min(d.start.y, p.y));
      const x2 = Math.min(crop.dispW, Math.max(d.start.x, p.x));
      const y2 = Math.min(crop.dispH, Math.max(d.start.y, p.y));
      crop.rect = { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) };
    }
    drawCrop();
  }

  function cropPointerUp(e) {
    if (!crop || !crop.drag) return;
    const d = crop.drag;
    crop.drag = null;
    if (d.mode === 'new' && (crop.rect.w < 12 || crop.rect.h < 12)) {
      crop.rect = d.orig; // 너무 작게 찍혔으면 원래대로
      drawCrop();
    }
  }

  function cropReset() {
    if (!crop) return;
    crop.rect = { x: 0, y: 0, w: crop.dispW, h: crop.dispH };
    crop.drag = null;
    drawCrop();
  }

  async function applyCrop() {
    if (!crop) return;
    const idx = crop.idx;
    const img = crop.img, iw = crop.iw, ih = crop.ih, dispW = crop.dispW, dispH = crop.dispH, r = crop.rect;
    let sx = Math.round(r.x * iw / dispW);
    let sy = Math.round(r.y * ih / dispH);
    let sw = Math.round(r.w * iw / dispW);
    let sh = Math.round(r.h * ih / dispH);
    sx = Math.max(0, Math.min(iw - 1, sx));
    sy = Math.max(0, Math.min(ih - 1, sy));
    sw = Math.max(1, Math.min(iw - sx, sw));
    sh = Math.max(1, Math.min(ih - sy, sh));
    if (sw < 16 || sh < 16) { toast('자를 영역이 너무 작아'); return; }
    const outScale = Math.min(1, MAX_IMAGE_SIDE / Math.max(sw, sh));
    const ow = Math.max(1, Math.round(sw * outScale));
    const oh = Math.max(1, Math.round(sh * outScale));
    const c = document.createElement('canvas');
    c.width = ow; c.height = oh;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, ow, oh);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, ow, oh);
    const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', CROP_QUALITY));
    if (!blob) { toast('자르기에 실패했어'); return; }
    let dataUrl;
    try { dataUrl = await blobToDataURL(blob); } catch (err) { toast('자르기에 실패했어'); return; }
    if (pendingImages[idx] === undefined) { closeCrop(); return; }
    const entry = pendingImages[idx];
    // 자른 결과가 새 원본이 됨 (현재 보정이 이미 적용된 픽셀). 모드 표시는 유지하고 재보정하지 않음
    entry.base = dataUrl; entry.baseW = ow; entry.baseH = oh; entry.rot = 0;
    entry.url = dataUrl; entry.width = ow; entry.height = oh;
    closeCrop();
    renderAttachments();
    updateSendBtn();
    persistPendingNow();
    toast('문제 부분만 잘랐어 (' + ow + '×' + oh + ')', 1600);
  }

  /* ───────────────────────── API 호출 ───────────────────────── */
  class ApiError extends Error {
    constructor(status, message, raw) {
      super(message || ('HTTP ' + status));
      this.name = 'ApiError';
      this.status = status;
      this.raw = raw || '';
    }
  }

  function normalizeBase(v) {
    let b = String(v == null ? settings.baseUrl : v).trim() || DEFAULT_BASE;
    b = b.replace(/\/+$/, '');
    b = b.replace(/\/chat\/completions$/i, '');
    try {
      const u = new URL(b);
      if (u.pathname === '/' || u.pathname === '') {
        b = u.origin + '/v1';
      }
    } catch (e) { /* 그대로 */ }
    return b;
  }

  async function fetchWithRetry(url, payload, signal, model, meta) {
    const p = Object.assign({}, payload);
    for (let attempt = 0; attempt < 5; attempt++) {
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + settings.apiKey.trim(),
            'X-APIMaster-Include-Billing': 'true',
          },
          body: JSON.stringify(p),
          signal: signal,
        });
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        throw new ApiError(0, 'NETWORK', e && e.message);
      }
      if (res.ok) return res;

      let errText = '';
      try { errText = await res.text(); } catch (e) { /* ignore */ }
      let msg = errText, type = '';
      try {
        const j = JSON.parse(errText);
        msg = (j.error && (j.error.message || j.error)) || j.message || errText;
        type = (j.error && j.error.type) || '';
      } catch (e) { /* text 그대로 */ }
      msg = String(msg || ('HTTP ' + res.status));
      const lower = (msg + ' ' + errText).toLowerCase();
      let changed = false;

      if (res.status === 400 || res.status === 422) {
        if (p.reasoning_effort && lower.indexOf('reasoning_effort') !== -1) {
          delete p.reasoning_effort;
          if (settings.noEffortModels.indexOf(model) === -1) { settings.noEffortModels.push(model); saveSettings(); }
          toast('이 모델은 reasoning_effort를 거부해서 빼고 다시 보냈어');
          changed = true;
        } else if (p.stream_options && (lower.indexOf('stream_options') !== -1 || lower.indexOf('include_usage') !== -1)) {
          delete p.stream_options;
          if (settings.noUsageModels.indexOf(model) === -1) { settings.noUsageModels.push(model); saveSettings(); }
          changed = true;
        } else if (p.stream === true && /\bstream\b/.test(lower) && lower.indexOf('stream_options') === -1) {
          p.stream = false;
          delete p.stream_options;
          changed = true;
        } else if (p.max_tokens && lower.indexOf('max_tokens') !== -1 && lower.indexOf('max_completion_tokens') !== -1) {
          p.max_completion_tokens = p.max_tokens;
          delete p.max_tokens;
          changed = true;
        } else if (p.web_search_options && (lower.indexOf('web_search') !== -1 || lower.indexOf('search_context') !== -1 || /unsupported|unknown|not supported|extra field/i.test(lower))) {
          delete p.web_search_options;
          if (meta) meta.searchDropped = true;
          if (settings.noSearchModels.indexOf(model) === -1) { settings.noSearchModels.push(model); saveSettings(); }
          toast('이 모델(' + model + ')은 웹 검색을 거부해서 빼고 다시 보냈어', 2200);
          changed = true;
        } else if (p.tools && (lower.indexOf('tool') !== -1 || /unsupported|unknown|not supported|extra field/i.test(lower))) {
          // v1.2.7: tools를 거부하는 모델은 도구를 빼고 일반 텍스트로 무중단 폴백
          delete p.tools; delete p.tool_choice;
          if (meta) meta.toolDropped = true;
          if (!Array.isArray(settings.noToolModels)) settings.noToolModels = [];
          if (settings.noToolModels.indexOf(model) === -1) { settings.noToolModels.push(model); saveSettings(); }
          toast('이 모델(' + model + ')은 계산 도구(tools)를 거부해서 빼고 다시 보냈어', 2200);
          changed = true;
        }
      }
      if (changed) continue;
      throw new ApiError(res.status, msg, errText);
    }
    throw new ApiError(400, '요청을 처리하지 못했어');
  }

  function describeError(err) {
    if (err && err.name === 'ApiError') {
      if (err.status === 401 || err.status === 403) return 'API 키가 거부됐어 (HTTP ' + err.status + '). 설정에서 키를 다시 확인해줘.';
      if (err.status === 404) return 'API 주소가 맞는지 확인해줘 (HTTP 404). 설정의 Base URL을 봐줘.';
      if (err.status === 429) return '요청 한도에 걸렸어 (HTTP 429). 잠깐 뒤 다시 시도해줘.';
      if (err.status === 0) return '네트워크 연결에 실패했어. 인터넷 연결을 확인해줘.';
      return 'API 오류 (HTTP ' + err.status + '): ' + String(err.message).slice(0, 300);
    }
    return '오류: ' + ((err && err.message) || String(err));
  }

  /* ───────────────────────── 🧮 계산·검산 도구 (v1.2.7) ───────────────────────── */
  // 시스템 프롬프트 없이 tools 정의만으로 모델이 직접 계산을 검산한다 (APIMaster gpt-6.3-astra function calling 실측 200).
  const CALC_TOOLS = [{
    type: 'function',
    function: {
      name: 'run_calculation',
      description: '정확한 산술 계산·검산이 필요할 때 JavaScript 수식을 실행해 결과를 돌려주는 계산기. 수식(expression)만 넣어. 예: "(872.73+813.33)*1.05", "Math.sqrt(2)*1000".',
      parameters: {
        type: 'object',
        properties: {
          expression: { type: 'string', description: 'JavaScript 산술 수식. 숫자, + - * / % ** ( ), Math.sqrt·round·abs·floor·ceil·log·log10·exp·pow·min·max 사용 가능' }
        },
        required: ['expression']
      }
    }
  }];
  const CALC_MAX_ROUNDS = 4;
  const CALC_FN_NAMES = ['abs', 'round', 'floor', 'ceil', 'sqrt', 'cbrt', 'pow', 'min', 'max', 'log', 'log10', 'log2', 'exp', 'sign', 'trunc', 'sin', 'cos', 'tan', 'hypot'];
  function runCalcExpression(expr) {
    let s = String(expr == null ? '' : expr).trim();
    if (!s) return { ok: false, error: '빈 수식' };
    if (s.length > 500) return { ok: false, error: '수식이 너무 길어(500자 제한)' };
    s = s.replace(/\bMath\./g, '');
    if (/[^0-9A-Za-z_+\-*/%().,\s]/.test(s)) return { ok: false, error: '허용되지 않는 문자가 있어 (숫자·연산자·괄호·Math 함수만)' };
    const noExp = s.replace(/\b\d+(?:\.\d+)?[eE][+-]?\d+\b/g, '0');
    const idents = noExp.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
    for (const id of idents) if (CALC_FN_NAMES.indexOf(id) === -1) return { ok: false, error: '허용되지 않는 이름: ' + id };
    try {
      const f = new Function(CALC_FN_NAMES.join(','), 'return (' + s + ');');
      const out = f.apply(null, CALC_FN_NAMES.map(n => Math[n]));
      if (typeof out !== 'number' || !isFinite(out)) return { ok: false, error: '결과가 숫자가 아니거나 무한대야' };
      return { ok: true, value: out };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }
  function mergeBilling(acc, b) {
    if (!b || typeof b !== 'object') return acc;
    if (!acc) {
      return {
        model: b.model || '', channel_id: b.channel_id, fallback_used: !!b.fallback_used,
        total_cost: num(b.total_cost), input_tokens: num(b.input_tokens), output_tokens: num(b.output_tokens),
        reasoning_tokens: num(b.reasoning_tokens), cache_read_tokens: num(b.cache_read_tokens), rounds: 1,
      };
    }
    acc.total_cost = num(acc.total_cost) + num(b.total_cost);
    acc.input_tokens = num(acc.input_tokens) + num(b.input_tokens);
    acc.output_tokens = num(acc.output_tokens) + num(b.output_tokens);
    acc.reasoning_tokens = num(acc.reasoning_tokens) + num(b.reasoning_tokens);
    acc.cache_read_tokens = num(acc.cache_read_tokens) + num(b.cache_read_tokens);
    acc.fallback_used = !!(acc.fallback_used || b.fallback_used);
    if (b.channel_id != null) acc.channel_id = b.channel_id;
    acc.rounds = num(acc.rounds) + 1;
    return acc;
  }
  function sumUsage(a, b) {
    if (!b) return a || null;
    if (!a) return Object.assign({}, b);
    return {
      prompt: num(a.prompt) + num(b.prompt), cached: num(a.cached) + num(b.cached),
      completion: num(a.completion) + num(b.completion), reasoning: num(a.reasoning) + num(b.reasoning),
      total: num(a.total) + num(b.total),
      cost: (a.cost != null || b.cost != null) ? num(a.cost) + num(b.cost) : null,
    };
  }

  async function readStream(res, asst, onRender, extra) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let lastRender = 0;

    const handleLine = (line) => {
      line = line.trim();
      if (!line || line.indexOf('data:') !== 0) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let j;
      try { j = JSON.parse(data); } catch (e) { return; }
      if (j && j.error) {
        const em = (j.error && j.error.message) || JSON.stringify(j.error);
        throw new ApiError(0, 'STREAM_ERROR: ' + em);
      }
      if (j && j.usage) {
        const u = makeUsage(j.usage, asst.model);
        if (extra) extra.usage = u; else asst.usage = u;
      }
      if (j && j.apimaster_billing) {
        // v1.2.7: 실제 채널·fallback·실청구 메타 (X-APIMaster-Include-Billing: true)
        if (extra) extra.billing = mergeBilling(extra.billing, j.apimaster_billing);
        else asst.billing = mergeBilling(asst.billing, j.apimaster_billing);
      }
      const choice = j && j.choices && j.choices[0];
      if (!choice) return;
      const d = choice.delta || choice.message || {};
      if (typeof d.reasoning_content === 'string') asst.reasoning += d.reasoning_content;
      else if (typeof d.reasoning === 'string') asst.reasoning += d.reasoning;
      else if (typeof d.thinking === 'string') asst.reasoning += d.thinking;
      if (typeof d.content === 'string') asst.content += d.content;
      else if (Array.isArray(d.content)) {
        for (const part of d.content) if (part && typeof part.text === 'string') asst.content += part.text;
      }
      if (Array.isArray(d.tool_calls) && extra) {
        // v1.2.7: 🧮 도구 호출 델타 누적 (index별 id·name·arguments 조각)
        extra.toolCalls = extra.toolCalls || [];
        for (const tc of d.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : (extra.toolCalls.length ? extra.toolCalls.length - 1 : 0);
          if (!extra.toolCalls[idx]) extra.toolCalls[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
          const cur = extra.toolCalls[idx];
          if (tc.id) cur.id = tc.id;
          if (tc.function) {
            if (tc.function.name) cur.function.name = tc.function.name;
            if (typeof tc.function.arguments === 'string') cur.function.arguments += tc.function.arguments;
          }
        }
      }
      if (d.annotations) collectCitations(asst, d.annotations);
      if (choice.message && choice.message.annotations) collectCitations(asst, choice.message.annotations);
      if (j.annotations) collectCitations(asst, j.annotations);
      if (choice.finish_reason) asst.finish = choice.finish_reason;
    };

    while (true) {
      const r = await reader.read();
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        handleLine(line);
      }
      const now = performance.now();
      if (now - lastRender > 90) {
        lastRender = now;
        if (onRender) onRender(asst);
      }
    }
    if (buf.trim()) handleLine(buf);
  }

  async function runStream(chat, asst, apiMessages) {
    const ctrl = new AbortController();
    streaming = { chatId: chat.id, msgId: asst.id, ctrl: ctrl };
    stopStreamFn = () => { try { ctrl.abort(); } catch (e) { /* ignore */ } };
    lastStreamSave = 0;
    updateSendBtn();
    updateHeader();

    const model = asst.model;
    const url = normalizeBase() + '/chat/completions';
    const wantEffort = asst.effort && asst.effort !== 'none' &&
      (isReasoningModel(model) || settings.effortAll) &&
      settings.noEffortModels.indexOf(model) === -1;
    const mt = parseInt(settings.maxTokens, 10);
    // v1.2.7: 🧮 계산·검산 도구 — 시스템 프롬프트 없이 tools 정의만으로 동작 (거부되면 자동으로 빼고 계속)
    const toolOn = isReasoningModel(model) && settings.calcTool !== false && (settings.noToolModels || []).indexOf(model) === -1;
    const messages = apiMessages.slice();
    const meta = {};
    let toolRounds = 0;
    let accUsage = null;
    let accBilling = null;

    try {
      for (;;) {
        const payload = { model: model, messages: messages, stream: true };
        if (settings.noUsageModels.indexOf(model) === -1) payload.stream_options = { include_usage: true };
        if (wantEffort) payload.reasoning_effort = apiEffort(asst.effort);
        if (Number.isFinite(mt) && mt > 0) payload.max_tokens = mt;
        if (asst.webSearch) payload.web_search_options = {};   // APIMaster 네이티브 웹검색 (v1.2.4)
        if (toolOn && !meta.toolDropped) { payload.tools = CALC_TOOLS; payload.tool_choice = 'auto'; }

        const round = {};
        asst.finish = null;
        const res = await fetchWithRetry(url, payload, ctrl.signal, model, meta);
        if (meta.searchDropped) {
          asst.webSearch = false;
          asst.webSearchNote = '이 모델(' + model + ')은 웹 검색을 지원하지 않아 검색 없이 답했어. 다른 모델을 고르면 최신 개정 검색을 쓸 수 있어.';
        }
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        let finish = null;
        if (ct.indexOf('json') !== -1) {
          // 비스트리밍 폴백
          const data = await res.json();
          if (data && data.error) throw new ApiError(0, String((data.error && data.error.message) || JSON.stringify(data.error)));
          const choice = data && data.choices && data.choices[0];
          const msg = (choice && (choice.message || choice.delta)) || {};
          if (typeof msg.reasoning_content === 'string') asst.reasoning += msg.reasoning_content;
          else if (typeof msg.reasoning === 'string') asst.reasoning += msg.reasoning;
          if (typeof msg.content === 'string') asst.content += msg.content;
          else if (Array.isArray(msg.content)) asst.content += msg.content.map(p => (p && p.text) || '').join('');
          if (msg.annotations) collectCitations(asst, msg.annotations);
          if (data && data.annotations) collectCitations(asst, data.annotations);
          finish = (choice && choice.finish_reason) || null;
          asst.finish = finish;
          if (data && data.usage) round.usage = makeUsage(data.usage, model);
          if (data && data.apimaster_billing) round.billing = mergeBilling(round.billing, data.apimaster_billing);
          if (msg.tool_calls) round.toolCalls = msg.tool_calls;
          if (asst.content || asst.reasoning) commitInFlightSend(asst);   // v1.2.6: 응답이 왔을 때만 초안 삭제
        } else {
          await readStream(res, asst, () => {
            if (asst.content || asst.reasoning) commitInFlightSend(asst);   // 첫 토큰 도착 = 전송 성공
            updateStreamingMessage(chat, asst, false);
          }, round);
          finish = asst.finish;
          if (asst.content || asst.reasoning) commitInFlightSend(asst);
        }

        if (round.usage) accUsage = sumUsage(accUsage, round.usage);
        if (round.billing) accBilling = mergeBilling(accBilling, round.billing);
        if (accUsage) asst.usage = accUsage;
        if (accBilling) asst.billing = accBilling;

        // 🧮 도구 호출 → 로컬 계산 → 결과를 대화에 넣고 이어서 응답 (최대 CALC_MAX_ROUNDS회)
        const tcs = round.toolCalls;
        if (finish === 'tool_calls' && tcs && tcs.length && toolOn && !meta.toolDropped && toolRounds < CALC_MAX_ROUNDS) {
          toolRounds++;
          const clean = tcs.map(tc => ({
            id: tc.id || ('call_' + uid()),
            type: 'function',
            function: { name: (tc.function && tc.function.name) || '', arguments: (tc.function && tc.function.arguments) || '' }
          }));
          messages.push({ role: 'assistant', content: '', tool_calls: clean });
          for (const tc of clean) {
            const fnName = tc.function.name;
            let arg = {};
            try { arg = JSON.parse(tc.function.arguments || '{}'); } catch (e) { arg = {}; }
            let result;
            if (fnName === 'run_calculation') result = runCalcExpression(arg.expression);
            else result = { ok: false, error: '지원하지 않는 도구: ' + fnName };
            if (!Array.isArray(asst.tools)) asst.tools = [];
            asst.tools.push({ name: fnName, expression: (arg && arg.expression) || '', ok: !!result.ok, value: result.ok ? String(result.value) : '', error: result.ok ? '' : String(result.error || '') });
            messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result.ok ? { ok: true, expression: arg.expression, result: String(result.value) } : { ok: false, error: result.error }) });
          }
          updateStreamingMessage(chat, asst, false);
          continue;
        }
        if (!asst.content && !asst.reasoning) throw new ApiError(0, '빈 응답을 받았어');
        break;
      }
    } catch (err) {
      const isAbort = !!(err && err.name === 'AbortError');
      if (rollbackInFlightSend(chat, asst)) {
        // v1.2.6: 전송 실패(HTTP 오류·네트워크·응답 전 중단) → 방금 메시지를 치우고 질문·사진을 입력창에 그대로 복원
        if (isAbort) toast('중단했어 · 질문과 사진은 입력창에 그대로 있어', 2600);
        else {
          const why = (err && err.name === 'ApiError') ? (err.status ? 'HTTP ' + err.status : '네트워크 오류') : '전송 오류';
          toast('전송 실패(' + why + ') · 질문과 사진은 입력창에 그대로 있어', 3000);
        }
      } else if (isAbort) {
        asst.aborted = true;
        if (!asst.content && !asst.reasoning) { asst.aborted = false; asst.error = '중단됐어.'; asst.canRetry = true; }
      } else {
        asst.error = describeError(err);
        asst.canRetry = true;
      }
    } finally {
      streaming = null;
      stopStreamFn = null;
      chat.updatedAt = Date.now();
      if (asst.usage && asst.usage.cost != null && !asst.usageLogged) {
        asst.usageLogged = true;
        logUsage(asst.usage, asst.model);
      }
      saveChats();
      updateSendBtn();
      renderAll();
      scrollBottom(false);
    }
  }

  function startAssistant(chat, apiMessages, sendInf) {
    const asst = {
      id: uid(), role: 'assistant', content: '', reasoning: '',
      model: settings.model, effort: settings.effort, subject: settings.subject,
      webSearch: webSearchActive(settings.model), citations: [],
      ts: Date.now(), usage: null, error: null,
    };
    if (sendInf) sendInf.asstId = asst.id;
    chat.messages.push(asst);
    saveChats();
    renderAll();
    scrollBottom(true);
    runStream(chat, asst, apiMessages);
  }

  // 질문과 관련 있는 약점(자주 헷갈리는 함정)을 골라 사용자 메시지에 표시하고 프롬프트에 넘긴다
  // v1.2.5: "함정 메모 자동 반영" 옵션이 켜졌을 때만 주입한다 (기본 OFF — 질문 초점 유지)
  function pickWeaknesses(subject, text) {
    if (!settings.weaknessAuto) return [];
    try { return relevantWeaknesses(subject, text); } catch (e) { return []; }
  }

  function sendCurrent() {
    if (streaming) return;
    const text = inputEl.value.trim();
    const images = pendingImages.map(it => it.url);
    const labels = pendingImages.map(it => it.label || '');
    if (!text && !images.length) return;
    if (!settings.apiKey || !settings.apiKey.trim()) {
      toast('설정에서 API 키를 먼저 넣어줘');
      openSettings();
      return;
    }
    // v1.2.6: 보내기 직전 초안을 한 번 더 확실히 저장해 둔다 (전송 성공 전까지 지우지 않음)
    saveDraftTextNow();
    persistPendingNow();
    // 자동 과목 분류 → 과목별 추천 모델·추론 자동 적용 (v1.2.4)
    const det = applyAutoSubject(text);
    const subj = det || settings.subject;
    const prevChat = getCurrentChat();
    const chat = ensureChat();
    const prevTitle = chat.title || '';
    const prevUpdatedAt = chat.updatedAt || 0;
    const prevSubject = chat.subject;
    const weak = pickWeaknesses(subj, text);
    const userMsg = { id: uid(), role: 'user', content: text, images: images, ts: Date.now(), subject: subj };
    if (images.length) userMsg.imageLabels = labels;
    if (settings.mode) userMsg.mode = settings.mode;
    if (weak.length) userMsg.weakUsed = weak.length;
    chat.messages.push(userMsg);
    chat.subject = subj;
    if (!chat.title) chat.title = makeTitle(text, images.length);
    chat.updatedAt = Date.now();
    // 보낸 사진은 IndexedDB에도 백업 (localStorage 한도로 비워져도 되살릴 수 있게)
    if (images.length) { try { idbPut(SENT_IMG_STORE, userMsg.id, images.slice()); } catch (e) { /* ignore */ } }

    const apiMessages = buildApiMessages(chat, null, webSearchActive(settings.model), undefined, weak);

    inFlightSend = {
      id: userMsg.id, asstId: null, chatId: chat.id, newChat: !prevChat,
      prevCurrentId: prevChat ? prevChat.id : null, prevTitle: prevTitle, prevUpdatedAt: prevUpdatedAt, prevSubject: prevSubject,
      text: inputEl.value || '', items: pendingImages.slice(), committed: false
    };
    try { localStorage.setItem(LS_INFLIGHT, JSON.stringify({ userMsgId: userMsg.id, chatId: chat.id, ts: Date.now() })); } catch (e) { /* ignore */ }

    inputEl.value = '';
    autoGrow();
    pendingImages = [];
    renderAttachments();
    updateSendBtn();

    startAssistant(chat, apiMessages, inFlightSend);
  }

  // 원탭 후속 질문처럼 입력창을 거치지 않고 바로 보내기
  function sendQuickText(text) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    text = String(text || '').trim();
    if (!text) return;
    if (!settings.apiKey || !settings.apiKey.trim()) { toast('설정에서 API 키를 먼저 넣어줘'); openSettings(); return; }
    const det = applyAutoSubject(text);
    const subj = det || settings.subject;
    const chat = ensureChat();
    const weak = pickWeaknesses(subj, text);
    const userMsg = { id: uid(), role: 'user', content: text, images: [], ts: Date.now(), subject: subj };
    if (weak.length) userMsg.weakUsed = weak.length;
    chat.messages.push(userMsg);
    chat.subject = subj;
    if (!chat.title) chat.title = makeTitle(text, 0);
    chat.updatedAt = Date.now();
    const apiMessages = buildApiMessages(chat, null, webSearchActive(settings.model), undefined, weak);
    startAssistant(chat, apiMessages);
  }

  function retryAssistant(msgId) {
    if (streaming) return;
    const chat = getCurrentChat();
    if (!chat) return;
    const idx = chat.messages.findIndex(m => m.id === msgId);
    if (idx < 0) return;
    const failed = chat.messages[idx];
    if (!failed || failed.role !== 'assistant') return;
    const lastUser = chat.messages[idx - 1];
    if (!lastUser || lastUser.role !== 'user') { toast('다시 보낼 질문을 찾지 못했어'); return; }
    const model = failed.model || settings.model;
    const effort = failed.effort || settings.effort;
    const prevUserMsg = chat.messages[idx - 1];
    chat.messages.splice(idx, 1);
    const weak = pickWeaknesses(prevUserMsg.subject || settings.subject, prevUserMsg.content || '');
    const apiMessages = buildApiMessages(chat, null, webSearchActive(model), undefined, weak);
    const asst = {
      id: uid(), role: 'assistant', content: '', reasoning: '',
      model: model, effort: effort, subject: prevUserMsg.subject || settings.subject,
      webSearch: webSearchActive(model), citations: [],
      ts: Date.now(), usage: null, error: null,
    };
    chat.messages.push(asst);
    chat.updatedAt = Date.now();
    saveChats();
    renderAll();
    scrollBottom(true);
    runStream(chat, asst, apiMessages);
  }

  // ↻ 다시 풀기: 같은 문제를 지금 선택한 모델·추론 강도로 다시 보낸다
  function regenerateAssistant(msgId) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    if (!settings.apiKey || !settings.apiKey.trim()) { toast('설정에서 API 키를 먼저 넣어줘'); openSettings(); return; }
    const chat = getCurrentChat();
    if (!chat) return;
    const idx = chat.messages.findIndex(m => m.id === msgId);
    if (idx < 0) return;
    const target = chat.messages[idx];
    if (!target || target.role !== 'assistant') return;
    const prevUser = chat.messages[idx - 1];
    if (!prevUser || prevUser.role !== 'user') { toast('다시 풀 문제를 찾지 못했어'); return; }
    chat.messages.splice(idx); // 이 답변과 그 뒤 메시지는 새 답변으로 대체
    const weak = pickWeaknesses(prevUser.subject || settings.subject, prevUser.content || '');
    const apiMessages = buildApiMessages(chat, null, webSearchActive(settings.model), undefined, weak);
    const asst = {
      id: uid(), role: 'assistant', content: '', reasoning: '',
      model: settings.model, effort: settings.effort, subject: prevUser.subject || settings.subject,
      webSearch: webSearchActive(settings.model), citations: [],
      ts: Date.now(), usage: null, error: null, regenOf: msgId,
    };
    chat.messages.push(asst);
    chat.updatedAt = Date.now();
    saveChats();
    renderAll();
    scrollBottom(true);
    toast('지금 설정(' + settings.model + ' · ' + settings.effort + ')으로 다시 풀어', 1600);
    runStream(chat, asst, apiMessages);
  }

  /* ───────────────────────── 북마크(오답노트) ───────────────────────── */
  function cleanPreview(s, n) {
    let t = String(s || '').replace(/```[\s\S]*?```/g, ' ').replace(/\$\$?/g, ' ');
    t = t.replace(/[#>*`\\_~]/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  function syncBookmarkButton(messageId) {
    const on = isBookmarked(messageId);
    messagesEl.querySelectorAll('[data-bookmark]').forEach(btn => {
      if (btn.getAttribute('data-bookmark') !== messageId) return;
      btn.classList.toggle('on', on);
      btn.textContent = on ? '★' : '☆';
      btn.title = on ? '북마크 해제' : '오답노트에 저장';
    });
  }

  function toggleBookmark(msgId) {
    const chat = getCurrentChat();
    if (!chat) return;
    const idx = chat.messages.findIndex(m => m.id === msgId);
    const m = chat.messages[idx];
    if (!m || m.role !== 'assistant' || !m.content) return;
    const ex = bookmarks.find(b => b.messageId === msgId);
    if (ex) { removeBookmark(ex.id); toast('북마크를 뺐어', 1400); return; }
    const q = idx > 0 && chat.messages[idx - 1].role === 'user' ? chat.messages[idx - 1] : null;
    const qText = q ? (String(q.content || '').trim() || ((q.images && q.images.length) ? '사진 문제' : '')) : '';
    const b = {
      id: uid(), chatId: chat.id, messageId: msgId,
      questionPreview: cleanPreview(qText, 160) || '사진 문제',
      questionFull: String(qText || '사진 문제').slice(0, 1500),
      answer: m.content,
      answerPreview: cleanPreview(m.content, 130),
      subject: m.subject || settings.subject || 'free',
      model: m.model || settings.model || '',
      createdAt: Date.now(),
      tags: [],
      reviewStage: 0,
      nextReviewAt: Date.now() + REVIEW_DAYS[0] * DAY_MS,
      reviewCount: 0,
      lapses: 0,
    };
    bookmarks.unshift(b);
    saveBookmarks();
    syncBookmarkButton(msgId);
    updateBmCount();
    toast('⭐ 오답노트에 저장했어 · 내일 첫 복습', 1700);
  }

  function removeBookmark(bmId) {
    const i = bookmarks.findIndex(b => b.id === bmId);
    if (i < 0) return;
    const b = bookmarks.splice(i, 1)[0];
    saveBookmarks();
    syncBookmarkButton(b.messageId);
    updateBmCount();
    if (!drawerEl.hidden && drawerTab === 'bookmarks') renderBookmarks();
  }

  function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function endOfToday() { const d = new Date(); d.setHours(23, 59, 59, 999); return d.getTime(); }
  function bmStage(b) { return Number.isFinite(Number(b.reviewStage)) ? Math.min(3, Math.max(0, Number(b.reviewStage))) : 0; }
  function bmDue(b) { return bmStage(b) < 3 && b.nextReviewAt != null && b.nextReviewAt <= endOfToday(); }
  function dueCount() { return bookmarks.filter(bmDue).length; }
  function reviewLabel(b) {
    const st = bmStage(b);
    if (st >= 3) return '✓ 복습 코스 완료';
    if (bmDue(b)) return b.nextReviewAt < startOfToday() ? '⏰ 오늘 복습 (밀린 복습)' : '⏰ 오늘 복습';
    const left = Math.max(1, Math.ceil((b.nextReviewAt - Date.now()) / DAY_MS));
    return '다음 복습 D-' + left;
  }
  function reviewDone(bmId) {
    const b = bookmarks.find(x => x.id === bmId);
    if (!b) return;
    let st = bmStage(b);
    if (st >= 3) { toast('이미 7일 복습 코스까지 끝났어', 1500); return; }
    st += 1;
    b.reviewStage = st;
    b.reviewCount = (b.reviewCount || 0) + 1;
    b.lastReviewedAt = Date.now();
    if (st >= 3) { b.nextReviewAt = null; toast('7일 복습 코스 완료! 🎉', 1700); }
    else { b.nextReviewAt = Date.now() + REVIEW_DAYS[st] * DAY_MS; toast('복습 완료 · 다음 복습은 ' + REVIEW_DAYS[st] + '일 뒤', 1600); }
    saveBookmarks();
    updateBmCount();
    if (!drawerEl.hidden) renderDrawer();
    if (bmDetailId === bmId) openBookmarkDetail(bmId);
    if (!flashModal.hidden && flashState) renderFlash();
  }
  function reviewAgain(bmId) {
    const b = bookmarks.find(x => x.id === bmId);
    if (!b) return;
    b.reviewStage = 0;
    b.lapses = (b.lapses || 0) + 1;
    b.reviewCount = (b.reviewCount || 0) + 1;
    b.lastReviewedAt = Date.now();
    b.nextReviewAt = Date.now() + REVIEW_DAYS[0] * DAY_MS;
    saveBookmarks();
    updateBmCount();
    if (!drawerEl.hidden) renderDrawer();
    if (bmDetailId === bmId) openBookmarkDetail(bmId);
    if (!flashModal.hidden && flashState) renderFlash();
    toast('다시 보기 · 내일 다시 나와', 1600);
  }
  function updateBmCount() {
    const c = el('bmCount');
    if (c) c.textContent = bookmarks.length ? ' ' + bookmarks.length : '';
    const due = dueCount();
    if (reviewBadge) {
      reviewBadge.hidden = due <= 0;
      reviewBadge.textContent = String(due);
    }
    const dc = el('bmDueCount');
    if (dc) dc.textContent = String(due);
    if (bmDueChip) bmDueChip.classList.toggle('active', bmDueOnly);
  }
  function normalizeTags(str) {
    const out = [];
    String(str || '').split(/[,\s#]+/).forEach(t => {
      t = t.trim();
      if (t && out.indexOf(t) === -1 && out.length < 8) out.push(t.slice(0, 20));
    });
    return out;
  }
  function setBookmarkTags(bmId, tags) {
    const b = bookmarks.find(x => x.id === bmId);
    if (!b) return;
    b.tags = tags;
    saveBookmarks();
    if (bmDetailId === bmId) openBookmarkDetail(bmId);
    if (!drawerEl.hidden) renderDrawer();
  }
  function addBookmarkTags(bmId, str) {
    const b = bookmarks.find(x => x.id === bmId);
    if (!b) return;
    const add = normalizeTags(str);
    if (!add.length) { toast('태그를 입력해줘', 1300); return; }
    b.tags = normalizeTags((b.tags || []).concat(add).join(','));
    saveBookmarks();
    if (bmDetailId === bmId) openBookmarkDetail(bmId);
    if (!drawerEl.hidden) renderDrawer();
    toast('태그 추가: ' + add.map(t => '#' + t).join(' '), 1400);
  }
  function removeBookmarkTag(bmId, tag) {
    const b = bookmarks.find(x => x.id === bmId);
    if (!b) return;
    b.tags = (b.tags || []).filter(t => t !== tag);
    saveBookmarks();
    if (bmDetailId === bmId) openBookmarkDetail(bmId);
    if (!drawerEl.hidden) renderDrawer();
  }

  function openBookmarkDetail(id) {
    const b = bookmarks.find(x => x.id === id);
    if (!b) return;
    bmDetailId = id;
    const st = bmStage(b);
    const tags = b.tags || [];
    el('bmDetailBody').innerHTML =
      `<div class="bm-q">` +
        `<span class="bm-tag">${esc(SUBJECT_LABEL[b.subject] || '자유 질문')} · ${esc(b.model || '')} · ${esc(timeLabel(b.createdAt))}</span>` +
        `<div class="bm-qtext">${esc(b.questionFull || b.questionPreview || '사진 문제')}</div>` +
      `</div>` +
      `<div class="bm-review">` +
        `<span class="bm-review-state">${esc(reviewLabel(b))}${b.reviewCount ? ' · 복습 ' + b.reviewCount + '회' : ''}</span>` +
        `<span class="bm-review-btns">` +
          (st < 3 ? `<button class="btn small primary" type="button" data-bmreview="done" data-bmid="${esc(b.id)}">복습 완료</button>` : '') +
          `<button class="btn small ghost" type="button" data-bmreview="again" data-bmid="${esc(b.id)}">다시 보기</button>` +
        `</span>` +
      `</div>` +
      `<div class="bm-tags-row">` +
        (tags.length ? tags.map(t => `<span class="bm-tagchip">#${esc(t)}<button type="button" data-bmtagrm="${esc(t)}" aria-label="태그 빼기">✕</button></span>`).join('') : '<span class="hint">아직 태그가 없어 — 아래에서 #태그를 붙여봐</span>') +
      `</div>` +
      `<div class="bm-tag-edit">` +
        `<input id="bmTagInput" type="text" placeholder="태그 추가 (예: 재평가, 함정)" maxlength="80" autocomplete="off">` +
        `<button class="btn ghost small" id="bmTagAdd" type="button">추가</button>` +
      `</div>` +
      `<div class="md bm-md">${renderMarkdown(b.answer || '')}</div>`;
    fitDisplayMath(el('bmDetailBody'));
    el('bmGoChat').hidden = !chats.some(c => c.id === b.chatId);
    bookmarkModal.hidden = false;
  }

  function closeBookmarkDetail() {
    bookmarkModal.hidden = true;
    bmDetailId = null;
  }

  function goBookmarkChat() {
    const b = bookmarks.find(x => x.id === bmDetailId);
    if (!b) return;
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    if (!chats.some(c => c.id === b.chatId)) { toast('그 대화는 삭제됐어. 저장된 풀이만 남아 있어'); return; }
    closeBookmarkDetail();
    switchChat(b.chatId);
    requestAnimationFrame(() => {
      const node = messagesEl.querySelector('.msg[data-id="' + b.messageId + '"]');
      if (node) {
        node.scrollIntoView({ block: 'center' });
        node.classList.add('flash');
        setTimeout(() => node.classList.remove('flash'), 1700);
      } else {
        toast('그 답변은 다시 풀기 등으로 바뀌었어. 북마크엔 저장돼 있어', 2200);
      }
    });
  }

  function filteredBookmarks() {
    let list = bookmarks.slice();
    if (bmDueOnly) list = list.filter(bmDue);
    if (bmFilter !== 'all') list = list.filter(b => kindOfSubject(b.subject || 'free') === bmFilter);
    if (bmTagFilter !== 'all') list = list.filter(b => (b.tags || []).indexOf(bmTagFilter) !== -1);
    const q = drawerQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(b =>
        [b.questionPreview, b.questionFull, b.answer, b.answerPreview, (b.tags || []).join(' '), b.model, SUBJECT_LABEL[b.subject]].join(' ').toLowerCase().indexOf(q) !== -1
      );
    }
    return list;
  }

  function renderTagFilters() {
    if (!bmTagFiltersEl) return;
    const counts = {};
    bookmarks.forEach(b => (b.tags || []).forEach(t => { counts[t] = (counts[t] || 0) + 1; }));
    const tags = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    if (bmTagFilter !== 'all' && tags.indexOf(bmTagFilter) === -1) bmTagFilter = 'all';
    if (!tags.length) { bmTagFiltersEl.hidden = true; bmTagFiltersEl.innerHTML = ''; return; }
    bmTagFiltersEl.hidden = false;
    bmTagFiltersEl.innerHTML = `<button class="tag-chip${bmTagFilter === 'all' ? ' active' : ''}" type="button" data-bmtagfilter="all">전체 태그</button>` +
      tags.map(t => `<button class="tag-chip${bmTagFilter === t ? ' active' : ''}" type="button" data-bmtagfilter="${esc(t)}">#${esc(t)}</button>`).join('');
  }

  function renderBookmarks() {
    bmFiltersEl.querySelectorAll('.bm-filter[data-bmfilter]').forEach(f => f.classList.toggle('active', f.dataset.bmfilter === bmFilter));
    if (bmDueChip) bmDueChip.classList.toggle('active', bmDueOnly);
    updateBmCount();
    renderTagFilters();
    const list = filteredBookmarks();
    const hasAnyFilter = bmFilter !== 'all' || bmTagFilter !== 'all' || bmDueOnly || drawerQuery.trim();
    if (!list.length) {
      bmListEl.innerHTML = '<p class="hint" style="text-align:center;padding:18px 0;line-height:1.7">' +
        (bookmarks.length ? '조건에 맞는 북마크가 없어' : '답변 밑 ☆을 누르면 여기에 모여') + '</p>';
      return;
    }
    bmListEl.innerHTML = list.map(b => {
      const tags = b.tags || [];
      const due = bmDue(b);
      const st = bmStage(b);
      const revCls = st >= 3 ? ' done' : (due ? ' due' : '');
      return `<div class="chat-item bm-item${due ? ' due' : ''}">` +
        `<button class="ci-main" data-bmopen="${esc(b.id)}">` +
          `<span class="ci-title">${esc(b.questionPreview || '사진 문제')}</span>` +
          `<span class="ci-sub">${esc(SUBJECT_LABEL[b.subject] || '자유 질문')} · ${esc(b.model || '')} · ${esc(timeLabel(b.createdAt))}</span>` +
          `<span class="bm-ans">${esc(b.answerPreview || '')}</span>` +
          `<span class="bm-meta"><span class="bm-rev${revCls}">${esc(reviewLabel(b))}</span>${tags.map(t => `<span class="bm-tagchip">#${esc(t)}</span>`).join('')}</span>` +
        `</button>` +
        (due ? `<button class="bm-done-btn" type="button" data-bmreview="done" data-bmid="${esc(b.id)}" title="오늘 복습 완료">복습 완료</button>` : '') +
        `<button class="ci-del bm-star" data-bmdel="${esc(b.id)}" aria-label="북마크 해제" title="북마크 해제">★</button>` +
      `</div>`;
    }).join('');
    if (!hasAnyFilter) updateBmCount();
  }

  function renderDrawer() {
    drawerEl.querySelectorAll('.dtab').forEach(t => {
      const on = t.dataset.dtab === drawerTab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (drawerSearchClear) drawerSearchClear.hidden = !drawerQuery;
    updateBmCount();
    const isChats = drawerTab === 'chats';
    el('drawerNew').hidden = !isChats;
    chatListEl.hidden = !isChats;
    bmPaneEl.hidden = isChats;
    if (isChats) renderChatList();
    else renderBookmarks();
  }

  /* ───────────────────────── 대화 목록 / 전환 ───────────────────────── */
  function chatSubjectOf(c) {
    if (c && SUBJECT_LABEL[c.subject]) return c.subject;
    // 과목 저장 전의 예전 대화도 유실 없이 분류: 마지막 답변 → 질문 순으로 유지
    const msgs = (c && c.messages) || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const s = msgs[i] && msgs[i].subject;
      if (s && SUBJECT_LABEL[s]) return s;
    }
    return 'calc';
  }
  function chatQuestionOf(c) {
    const msgs = (c && c.messages) || [];
    const u = msgs.find(m => m && m.role === 'user');
    if (!u) return '';
    const t = cleanPreview(u.content || '', 50);
    if (t) return t;
    return (u.images && u.images.length) ? '사진 문제 ' + u.images.length + '장' : '';
  }
  function filteredChats() {
    const q = drawerQuery.trim().toLowerCase();
    let list = chats.filter(c => c.messages.length);
    if (chatFilter !== 'all') list = list.filter(c => chatSubjectOf(c) === chatFilter);
    if (q) {
      list = list.filter(c => {
        if (String(c.title || '').toLowerCase().indexOf(q) !== -1) return true;
        if (chatSubjectOf(c).toLowerCase().indexOf(q) !== -1 || (SUBJECT_LABEL[chatSubjectOf(c)] || '').toLowerCase().indexOf(q) !== -1) return true;
        return c.messages.some(m => String(m.content || '').toLowerCase().indexOf(q) !== -1);
      });
    }
    return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }
  function renderChatFilters() {
    if (!chatFiltersEl) return;
    const all = chats.filter(c => c.messages.length);
    const counts = {};
    all.forEach(c => { const s = chatSubjectOf(c); counts[s] = (counts[s] || 0) + 1; });
    const tabs = ['all'].concat(SUBJECT_IDS).concat(counts.calc ? ['calc'] : []);
    if (chatFilter !== 'all' && tabs.indexOf(chatFilter) === -1) chatFilter = 'all';
    chatFiltersEl.innerHTML = tabs.map(id => {
      const n = id === 'all' ? all.length : (counts[id] || 0);
      const label = id === 'all' ? '전체' : (SUBJECT_LABEL[id] || id);
      return `<button class="cf-chip${chatFilter === id ? ' active' : ''}" type="button" role="tab" aria-selected="${chatFilter === id ? 'true' : 'false'}" data-chatfilter="${esc(id)}">${esc(label)}${n ? `<span>${n}</span>` : ''}</button>`;
    }).join('');
  }
  function renderChatList() {
    renderChatFilters();
    const sorted = filteredChats();
    if (!sorted.length) {
      chatListEl.innerHTML = '<p class="hint" style="text-align:center;padding:18px 0">' + (chats.length ? '조건에 맞는 대화가 없어' : '저장된 대화가 없어') + '</p>';
      return;
    }
    chatListEl.innerHTML = sorted.map(c => {
      const subj = chatSubjectOf(c);
      const sub = timeLabel(c.updatedAt) + ' · ' + c.messages.length + '개' + (c.messages.some(m => m.images && m.images.length) ? ' · 📷' : '');
      const q = chatQuestionOf(c);
      const active = c.id === currentId ? ' active' : '';
      return `<div class="chat-item${active}" data-chatsubject="${esc(subj)}">
        <button class="ci-main" data-open="${esc(c.id)}"><span class="ci-top"><span class="ci-badge subj-${esc(subj)}">${esc(SUBJECT_LABEL[subj] || subj)}</span><span class="ci-date">${esc(sub)}</span></span><span class="ci-title">${esc(c.title || '새 대화')}</span>${q ? `<span class="ci-q">Q. ${esc(q)}</span>` : ''}</button>
        <button class="ci-del" data-del="${esc(c.id)}" aria-label="삭제"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V5h6v2M6 7l1.12 12h9.76L18 7M10 11v5M14 11v5"/></svg></button>
      </div>`;
    }).join('');
  }

  function openDrawer() { drawerTab = 'chats'; renderDrawer(); drawerEl.hidden = false; }
  function closeDrawer() { drawerEl.hidden = true; }

  function newChat() {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    currentId = null;
    try { localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
    closeDrawer();
    renderAll();
    scrollBottom(true);
    inputEl.focus();
  }

  function switchChat(id) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    if (!chats.some(c => c.id === id)) return;
    currentId = id;
    try { localStorage.setItem(LS_CURRENT, id); } catch (e) { /* ignore */ }
    closeDrawer();
    renderAll();
    scrollBottom(true);
  }

  /* ───────────────────────── 설정 ───────────────────────── */
  function renderCustomModels() {
    if (!settings.customModels.length) { customModelsEl.innerHTML = ''; return; }
    customModelsEl.innerHTML = settings.customModels.map(id =>
      `<span class="cm-chip">${esc(id)}<button data-rmmodel="${esc(id)}" aria-label="모델 빼기">×</button></span>`
    ).join('');
  }

  function openSettings() {
    setKey.value = settings.apiKey || '';
    setKey.type = 'password';
    el('btnShowKey').textContent = '보기';
    setBase.value = settings.baseUrl || DEFAULT_BASE;
    setCustomModel.value = '';
    setMaxTokens.value = settings.maxTokens || '';
    setEffortAll.checked = !!settings.effortAll;
    setAutoModel.checked = settings.autoModel !== false;
    if (setCalcTool) setCalcTool.checked = settings.calcTool !== false;
    if (setAutoSubject) setAutoSubject.checked = settings.subjectAuto !== false;
    testResultEl.textContent = '';
    testResultEl.className = 'test-result';
    renderCustomModels();
    renderDisplaySettings();
    renderEffortUI();
    renderSearchUI();
    renderCostUI();
    settingsModal.hidden = false;
  }
  function closeSettings() {
    saveSettings();
    settingsModal.hidden = true;
  }

  async function testConnection() {
    const base = normalizeBase(setBase.value);
    const key = setKey.value.trim();
    if (!key) { testResultEl.className = 'test-result err'; testResultEl.textContent = '키를 먼저 입력해줘'; return; }
    testResultEl.className = 'test-result';
    testResultEl.textContent = '확인 중…';
    try {
      const res = await fetch(base + '/models', { headers: { 'Authorization': 'Bearer ' + key } });
      if (res.ok) {
        let n = 0;
        try { const j = await res.json(); n = (j.data || j.models || []).length; } catch (e) { /* ignore */ }
        testResultEl.className = 'test-result ok';
        testResultEl.textContent = '연결 OK' + (n ? ' · 모델 ' + n + '개' : '');
      } else if (res.status === 401 || res.status === 403) {
        testResultEl.className = 'test-result err';
        testResultEl.textContent = '키가 거부됐어 (HTTP ' + res.status + ')';
      } else if (res.status === 404 || res.status === 405) {
        testResultEl.className = 'test-result err';
        testResultEl.textContent = '이 주소는 /models를 지원하지 않아';
      } else {
        testResultEl.className = 'test-result err';
        testResultEl.textContent = 'HTTP ' + res.status;
      }
    } catch (e) {
      testResultEl.className = 'test-result err';
      testResultEl.textContent = '연결 실패 (주소·네트워크 확인)';
    }
  }

  function addCustomModel() {
    const id = setCustomModel.value.trim();
    if (!id) return;
    if (!/^[A-Za-z0-9._:\/-]{2,80}$/.test(id)) { toast('모델 ID 형식이 이상해'); return; }
    if (!MODEL_PRESETS.some(p => p.id === id) && settings.customModels.indexOf(id) === -1) {
      settings.customModels.push(id);
    }
    settings.model = id;
    saveSettings();
    setCustomModel.value = '';
    renderCustomModels();
    renderChips();
    updateHeader();
    toast(id + ' 추가·선택됨');
  }

  /* ───────────────────────── 화면 설정 (테마·글자 크기) ───────────────────────── */
  function setThemeMode(t) {
    if (['light', 'dark', 'system'].indexOf(t) === -1) return;
    settings.theme = t;
    saveSettings();
    applyTheme();
    renderDisplaySettings();
  }
  function setFontSizeMode(f) {
    if (['small', 'normal', 'large'].indexOf(f) === -1) return;
    settings.fontSize = f;
    saveSettings();
    applyTheme();
    renderDisplaySettings();
    renderCostUI();
  }
  // 설정 화면의 '사진 자동 선명화' 기본값 (자동 선명 / 흑백 스캔 / 끄기)
  function setEnhanceMode(m) {
    settings.enhance = normalizeEnhanceMode(m);
    saveSettings();
    renderDisplaySettings();
    toast('사진 자동 선명화: ' + ENHANCE_LABEL[settings.enhance], 1500);
  }

  /* ───────────────────────── 비용 대시보드 ───────────────────────── */
  function costDashboardHTML() {
    const today = todaySpend();
    const m = monthStats();
    const budget = Number(usageLog.budget) > 0 ? Number(usageLog.budget) : DEFAULT_BUDGET;
    const remain = budget - m.cost;
    const todayCalls = (usageLog.days[dayKey()] && usageLog.days[dayKey()].calls) || 0;
    const avg = m.calls ? m.cost / m.calls : 0;
    const estCalls = (avg > 0 && remain > 0) ? Math.floor(remain / avg) : null;
    const pct = Math.min(100, Math.max(0, (m.cost / budget) * 100));
    const note = remain < 0
      ? '이번 달 예산을 넘었어.'
      : (estCalls != null ? '이번 달 평균 단가 기준 약 ' + fmtInt(estCalls) + '회 더 가능해.' : '아직 이번 달 사용 기록이 없어.');
    return `<div class="cost-stats">` +
        `<div class="cost-stat"><span>오늘</span><b>${fmtUsd(today)}</b><small>${fmtInt(todayCalls)}회</small></div>` +
        `<div class="cost-stat"><span>이번 달</span><b>${fmtUsd(m.cost)}</b><small>${fmtInt(m.calls)}회</small></div>` +
        `<div class="cost-stat"><span>남은 예상</span><b class="${remain < 0 ? 'over' : ''}">${remain < 0 ? '-' + fmtUsd(-remain) : fmtUsd(remain)}</b><small>예산 ${fmtUsd(budget)}</small></div>` +
      `</div>` +
      `<div class="cost-bar"><i style="width:${pct.toFixed(1)}%"></i></div>` +
      `<p class="hint">${note} APIMaster 공개 단가 + default 그룹 5% 수수료 기준 추정이라 실제 청구와 다를 수 있어.</p>`;
  }
  function renderCostUI() {
    const pop = el('costPopBody');
    if (pop) pop.innerHTML = costDashboardHTML();
    const box = el('setCostBox');
    if (box) {
      const budget = Number(usageLog.budget) > 0 ? Number(usageLog.budget) : DEFAULT_BUDGET;
      box.innerHTML = costDashboardHTML() +
        `<div class="key-row" style="margin-top:9px">` +
          `<input type="number" id="setBudget" inputmode="decimal" min="0" step="0.5" value="${esc(String(budget))}" aria-label="이번 달 예산 (USD)">` +
          `<button class="btn ghost small" id="btnSaveBudget" type="button">예산 저장</button>` +
        `</div>` +
        `<p class="hint">이번 달 예산(USD) — 기본 $2.00 · 남은 예상 = 예산 − 이번 달 지출</p>`;
    }
    updateHeader();
  }
  function toggleCostPopover(force) {
    const show = force != null ? force : costPopover.hidden;
    if (show) { renderCostUI(); costPopover.hidden = false; }
    else costPopover.hidden = true;
  }
  function saveBudget() {
    const inp = el('setBudget');
    if (!inp) return;
    const v = Number(inp.value);
    if (!Number.isFinite(v) || v <= 0) { toast('0보다 큰 예산 금액을 넣어줘', 1600); return; }
    usageLog.budget = Math.round(v * 100) / 100;
    saveUsage();
    renderCostUI();
    toast('월 예산 $' + usageLog.budget.toFixed(2) + ' 저장', 1500);
  }

  /* ───────────────────────── 음성 질문 (Web Speech API) ───────────────────────── */
  function toggleVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (voice.listening) {
      try { if (voice.rec) voice.rec.stop(); } catch (e) { /* ignore */ }
      return;
    }
    if (!SR) { toast('이 브라우저는 음성 입력을 지원하지 않아. Chrome·삼성 인터넷 최신에서 써줘', 2800); return; }
    let rec;
    try {
      rec = new SR();
      rec.lang = 'ko-KR';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
    } catch (e) { toast('음성 입력을 시작하지 못했어', 2000); return; }
    voice.rec = rec;
    voice.listening = true;
    voice.base = inputEl.value ? (inputEl.value.replace(/\s+$/, '') + ' ') : '';
    const mic = el('btnMic');
    mic.classList.add('listening');
    mic.title = '듣는 중… 다시 누르면 멈춰';
    inputEl.placeholder = '듣는 중… 말해줘';
    rec.onresult = (ev) => {
      let txt = '';
      try {
        for (let i = 0; i < ev.results.length; i++) txt += ev.results[i][0].transcript;
      } catch (e) { /* ignore */ }
      inputEl.value = voice.base + txt;
      autoGrow();
      updateSendBtn();
      scheduleDraftTextSave();
    };
    rec.onerror = (ev) => {
      const code = ev && ev.error;
      if (code === 'not-allowed' || code === 'service-not-allowed') toast('마이크 권한이 필요해. 브라우저 설정에서 마이크를 허용해줘', 2600);
      else if (code === 'no-speech') toast('말소리가 안 들렸어. 다시 눌러서 말해줘', 2000);
      else if (code !== 'aborted') toast('음성 입력 오류: ' + code, 2200);
    };
    rec.onend = () => {
      voice.listening = false;
      voice.rec = null;
      mic.classList.remove('listening');
      mic.title = '음성 질문';
      updatePlaceholder();
      updateSendBtn();
      if (inputEl.value.trim()) { autoGrow(); }
      saveDraftTextNow();
    };
    try { rec.start(); } catch (e) {
      voice.listening = false; voice.rec = null;
      mic.classList.remove('listening');
      updatePlaceholder();
      toast('음성 입력을 시작하지 못했어', 2000);
    }
  }

  /* ───────────────────────── 인앱 카메라 (getUserMedia) ───────────────────────── */
  function triggerSystemCamera() {
    try {
      const inp = el('cameraInput');
      inp.value = '';
      inp.click();
    } catch (e) { toast('카메라를 열지 못했어. 설정에서 카메라 권한을 확인해줘', 2600); }
  }
  function showCamFallback(msg) {
    camFallbackMsg.textContent = msg || '인앱 카메라를 열지 못했어.';
    camFallbackPanel.hidden = false;
    camVideo.style.visibility = 'hidden';
    camMsg.textContent = '';
    camShutter.disabled = true;
  }
  function openLiveCamera() {
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
      toast('인앱 카메라를 지원하지 않아 시스템 카메라를 열게', 2000);
      triggerSystemCamera();
      return;
    }
    camFallbackPanel.hidden = true;
    camVideo.style.visibility = 'visible';
    camMsg.textContent = '카메라 준비 중…';
    camShutter.disabled = true;
    camModal.hidden = false;
    const constraints = { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } };
    navigator.mediaDevices.getUserMedia(constraints).then(stream => {
      camStream = stream;
      try { camVideo.srcObject = stream; } catch (e) { camVideo.srcObject = stream; }
      camVideo.muted = true;
      const p = camVideo.play();
      if (p && p.catch) p.catch(() => { /* ignore */ });
      let tries = 0;
      const wait = () => {
        if (!camModal.hidden && camStream) {
          if (camVideo.videoWidth > 0) { camMsg.textContent = ''; camShutter.disabled = false; return; }
          if (tries++ < 50) { setTimeout(wait, 120); return; }
          camMsg.textContent = '카메라 영상을 기다리는 중…';
        }
      };
      wait();
    }).catch(err => {
      const name = (err && err.name) || '';
      const denied = name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError';
      showCamFallback(denied ? '카메라 권한이 없어서 인앱 카메라를 못 열었어. 아래 버튼으로 시스템 카메라를 열어줘.' : '인앱 카메라를 열지 못했어. 아래 버튼으로 시스템 카메라를 열어줘.');
      triggerSystemCamera();
    });
  }
  function closeLiveCamera() {
    if (camStream) {
      try { camStream.getTracks().forEach(t => t.stop()); } catch (e) { /* ignore */ }
      camStream = null;
    }
    try { camVideo.pause(); } catch (e) { /* ignore */ }
    try { camVideo.srcObject = null; } catch (e) { /* ignore */ }
    camModal.hidden = true;
    camShutter.disabled = true;
    camMsg.textContent = '';
    camFallbackPanel.hidden = true;
  }
  async function captureFromVideo() {
    if (!camStream) return;
    const w0 = camVideo.videoWidth, h0 = camVideo.videoHeight;
    if (!w0 || !h0) { toast('카메라 영상이 아직 준비 안 됐어. 잠시 뒤 다시 눌러줘', 1800); return; }
    let base;
    try { base = resizedJpegDataUrl(camVideo, w0, h0, BASE_QUALITY); } catch (e) { toast('촬영에 실패했어', 1600); return; }
    closeLiveCamera();
    if (pendingImages.length >= MAX_IMAGES) { toast('사진은 한 번에 최대 ' + MAX_IMAGES + '장까지'); return; }
    try {
      const entry = await createPendingEntry(base.dataUrl, base.width, base.height, normalizeEnhanceMode(settings.enhance), base.canvas);
      pendingImages.push(entry);
      persistPendingNow();
    } catch (e) { toast(e.message || '촬영에 실패했어', 1600); return; }
    renderAttachments();
    updateSendBtn();
    openCrop(pendingImages.length - 1);
    toast('촬영했어 · 문제 부분만 잘라줘', 1700);
  }

  /* ───────────────────────── 플래시카드 ───────────────────────── */
  function flashList() {
    const list = filteredBookmarks();
    return list.length ? list : bookmarks.slice();
  }
  function openFlashcards() {
    const list = flashList();
    if (!list.length) { toast('플래시카드로 볼 북마크가 없어. 답변 밑 ☆로 저장해줘', 2200); return; }
    flashState = { list: list, idx: 0, flipped: false };
    closeDrawer();
    flashModal.hidden = false;
    renderFlash();
  }
  function renderFlash() {
    if (!flashState) return;
    const b = flashState.list[flashState.idx];
    if (!b) return;
    el('flashCount').textContent = (flashState.idx + 1) + ' / ' + flashState.list.length;
    const card = el('flashCard');
    card.classList.toggle('flipped', !!flashState.flipped);
    card.scrollTop = 0;
    const tags = b.tags || [];
    el('flashFront').innerHTML =
      `<span class="bm-tag" style="align-self:flex-start">${esc(SUBJECT_LABEL[b.subject] || '자유 질문')} · ${esc(b.model || '')}</span>` +
      (tags.length ? `<div class="bm-tags-row">${tags.map(t => `<span class="bm-tagchip">#${esc(t)}</span>`).join('')}</div>` : '') +
      `<div class="flash-q">${esc(b.questionFull || b.questionPreview || '사진 문제')}</div>` +
      `<div class="flash-hint">탭하면 풀이가 보여</div>`;
    el('flashBack').innerHTML = `<div class="flash-ans md">${renderMarkdown(b.answer || '')}</div><div class="flash-hint">탭하면 문제로 돌아가</div>`;
    fitDisplayMath(el('flashBack'));
    el('flashFlip').textContent = flashState.flipped ? '문제 보기' : '풀이 보기';
    el('flashPrev').disabled = flashState.idx <= 0;
    el('flashNext').disabled = flashState.idx >= flashState.list.length - 1;
  }
  function flashMove(d) {
    if (!flashState) return;
    const next = flashState.idx + d;
    if (next < 0 || next >= flashState.list.length) return;
    flashState.idx = next;
    flashState.flipped = false;
    renderFlash();
  }
  function flashFlip() {
    if (!flashState) return;
    flashState.flipped = !flashState.flipped;
    renderFlash();
  }
  function closeFlashcards() { flashModal.hidden = true; flashState = null; }

  /* ───────────────────────── 2모델 비교 ───────────────────────── */
  function compareModelsFor(aModel) { return allModels().map(m => m.id).filter(id => id !== aModel); }
  function defaultCompareModel(aModel) {
    const all = compareModelsFor(aModel);
    if (!all.length) return null;
    const prefer = /^gpt/i.test(String(aModel || ''))
      ? ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-sonnet-5-5']
      : ['gpt-6.3-astra', 'gpt-6.2-sol'];
    for (const p of prefer) if (all.indexOf(p) !== -1) return p;
    return all[0];
  }
  function openCompare(msgId) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const chat = getCurrentChat();
    const m = chat && chat.messages.find(x => x.id === msgId);
    if (!m || m.role !== 'assistant' || !m.content) return;
    const aModel = m.model || settings.model;
    const models = compareModelsFor(aModel);
    if (!models.length) { toast('비교할 다른 모델이 없어. 설정에서 모델을 추가해줘', 2000); return; }
    const existing = m.compare && m.compare.model && models.indexOf(m.compare.model) !== -1 && m.compare.content && !m.compare.error && !m.compare.pending ? m.compare.model : null;
    const modelB = existing || defaultCompareModel(aModel);
    if (cmp && cmp.ctrl) { try { cmp.ctrl.abort(); } catch (e) { /* ignore */ } }
    cmp = { msgId: msgId, chatId: chat.id, modelB: modelB, ctrl: null, side: 'a' };
    compareModal.hidden = false;
    renderComparePick(m);
    renderCompareCols(m);
    if (!existing) startCompare(msgId, modelB);
  }
  async function startCompare(msgId, modelB) {
    if (!cmp) return;
    const chat = chats.find(c => c.id === cmp.chatId);
    if (!chat) return;
    const idx = chat.messages.findIndex(x => x.id === msgId);
    if (idx < 0) return;
    const aMsg = chat.messages[idx];
    if (!modelB) return;
    if (!settings.apiKey || !settings.apiKey.trim()) { toast('설정에서 API 키를 먼저 넣어줘'); closeCompare(); openSettings(); return; }
    if (cmp.ctrl) { try { cmp.ctrl.abort(); } catch (e) { /* ignore */ } }
    const ctrl = new AbortController();
    cmp.ctrl = ctrl;
    cmp.modelB = modelB;
    const bSearch = webSearchActive(modelB);
    aMsg.compare = { model: modelB, content: '', reasoning: '', usage: null, effort: settings.effort, pending: true, error: null, ts: Date.now(), webSearch: bSearch, citations: [] };
    saveChats();
    renderComparePick(aMsg);
    renderCompareCols(aMsg);
    const api = buildApiMessages(chat, idx, bSearch);
    const tmp = { content: '', reasoning: '', usage: null, finish: null, model: modelB, citations: [] };
    const update = () => {
      if (!cmp || cmp.msgId !== msgId || cmp.modelB !== modelB || ctrl.signal.aborted) return;
      aMsg.compare.content = tmp.content;
      aMsg.compare.reasoning = tmp.reasoning;
      aMsg.compare.usage = tmp.usage;
      aMsg.compare.citations = tmp.citations || [];
      renderCompareCols(aMsg);
    };
    try {
      const url = normalizeBase() + '/chat/completions';
      const payload = { model: modelB, messages: api, stream: true };
      if (settings.noUsageModels.indexOf(modelB) === -1) payload.stream_options = { include_usage: true };
      const wantEffort = settings.effort && settings.effort !== 'none' &&
        (isReasoningModel(modelB) || settings.effortAll) &&
        settings.noEffortModels.indexOf(modelB) === -1;
      if (wantEffort) payload.reasoning_effort = apiEffort(settings.effort);
      const mt = parseInt(settings.maxTokens, 10);
      if (Number.isFinite(mt) && mt > 0) payload.max_tokens = mt;
      if (bSearch) payload.web_search_options = {};
      const meta = {};
      const res = await fetchWithRetry(url, payload, ctrl.signal, modelB, meta);
      if (meta.searchDropped) { aMsg.compare.webSearch = false; tmp.webSearch = false; }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.indexOf('json') !== -1) {
        const data = await res.json();
        if (data && data.error) throw new ApiError(0, String((data.error && data.error.message) || JSON.stringify(data.error)));
        const choice = data && data.choices && data.choices[0];
        const msg = (choice && (choice.message || choice.delta)) || {};
        if (typeof msg.reasoning_content === 'string') tmp.reasoning = msg.reasoning_content;
        else if (typeof msg.reasoning === 'string') tmp.reasoning = msg.reasoning;
        if (typeof msg.content === 'string') tmp.content = msg.content;
        else if (Array.isArray(msg.content)) tmp.content = msg.content.map(p => (p && p.text) || '').join('');
        if (msg.annotations) collectCitations(tmp, msg.annotations);
        if (data && data.usage) tmp.usage = makeUsage(data.usage, modelB);
        if (!tmp.content && !tmp.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      } else {
        await readStream(res, tmp, update);
        if (!tmp.content && !tmp.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      }
      aMsg.compare.content = tmp.content;
      aMsg.compare.reasoning = tmp.reasoning;
      aMsg.compare.usage = tmp.usage;
      aMsg.compare.citations = tmp.citations || [];
      aMsg.compare.pending = false;
      aMsg.compare.error = null;
      aMsg.compare.ts = Date.now();
      if (tmp.usage && tmp.usage.cost != null) logUsage(tmp.usage, modelB);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        /* 닫기 또는 다른 모델 선택으로 취소됨 */
      } else if (cmp && cmp.msgId === msgId && cmp.modelB === modelB) {
        aMsg.compare.pending = false;
        aMsg.compare.error = describeError(err);
      }
    } finally {
      if (cmp && cmp.ctrl === ctrl) cmp.ctrl = null;
    }
    saveChats();
    if (currentId === chat.id && !streaming) renderAll();
    if (cmp && cmp.msgId === msgId) renderCompareCols(aMsg);
  }
  function renderComparePick(m) {
    const models = compareModelsFor(m.model || settings.model);
    el('cmpPick').innerHTML = models.map(id =>
      `<button class="cmp-chip${cmp && cmp.modelB === id ? ' active' : ''}" type="button" data-cmpmodel="${esc(id)}">B · ${esc(id)}</button>`
    ).join('');
  }
  function renderCompareCols(m) {
    const side = (cmp && cmp.side) || 'a';
    const aModel = m.model || settings.model;
    const c = m.compare || null;
    const bModel = (cmp && cmp.modelB) || (c && c.model) || '—';
    let bBody;
    if (!c) bBody = '<div class="typing"><i></i><i></i><i></i><span>준비 중…</span></div>';
    else if (c.pending && !c.content) bBody = '<div class="typing"><i></i><i></i><i></i><span>' + esc(bModel) + ' 답변 준비 중…</span></div>';
    else if (c.error && !c.content) bBody = '<div class="msg-error">' + esc(c.error) + '</div>';
    else bBody = (c.reasoning ? `<details class="think"><summary>생각 과정</summary><pre>${esc(c.reasoning)}</pre></details>` : '') +
      `<div class="md">${renderMarkdown(c.content || '')}</div>` +
      (c.citations && c.citations.length ? sourcesHTML(c.citations) : '') +
      (c.error ? `<div class="msg-error">${esc(c.error)}</div>` : '');
    let bFoot = '';
    if (c && (c.content || c.usage)) {
      bFoot = `<div class="cmp-foot">${c.usage ? statsHTML({ usage: c.usage }) : '<span class="stats">토큰 정보 없음</span>'}</div>`;
    }
    el('cmpTabs').innerHTML =
      `<button class="cmp-tab${side === 'a' ? ' active' : ''}" type="button" data-cmptab="a">${esc(aModel)}</button>` +
      `<button class="cmp-tab${side === 'b' ? ' active' : ''}" type="button" data-cmptab="b">${esc(bModel)}</button>`;
    el('cmpGrid').innerHTML =
      `<div class="cmp-col${side === 'a' ? ' active' : ''}" data-side="a">` +
        `<div class="cmp-head"><b>A · ${esc(aModel)}${m.effort && m.effort !== 'none' ? ' · ' + esc(m.effort) : ''}</b><button class="foot-btn" type="button" data-cmpcopy="a">복사</button></div>` +
        `<div class="cmp-body md">${renderMarkdown(m.content || '')}</div>` +
        (m.citations && m.citations.length ? sourcesHTML(m.citations) : '') +
        `<div class="cmp-foot">${statsHTML(m)}</div>` +
      `</div>` +
      `<div class="cmp-col${side === 'b' ? ' active' : ''}" data-side="b">` +
        `<div class="cmp-head"><b>B · ${esc(bModel)}${c && c.effort && c.effort !== 'none' ? ' · ' + esc(c.effort) : ''}</b><button class="foot-btn" type="button" data-cmpcopy="b"${c && c.content ? '' : ' disabled'}>복사</button></div>` +
        `<div class="cmp-body">${bBody}</div>` +
        bFoot +
      `</div>`;
    fitDisplayMath(el('cmpGrid'));
  }
  function closeCompare() {
    if (cmp && cmp.ctrl) { try { cmp.ctrl.abort(); } catch (e) { /* ignore */ } }
    if (cmp) {
      const chat = chats.find(c => c.id === cmp.chatId);
      const aMsg = chat && chat.messages.find(x => x.id === cmp.msgId);
      if (aMsg && aMsg.compare && aMsg.compare.pending) { aMsg.compare = null; saveChats(); if (currentId === chat.id) renderAll(); }
    }
    compareModal.hidden = true;
    cmp = null;
  }

  /* ───────────────────────── 파일 내려받기 · 표 복사 ───────────────────────── */
  function downloadFile(name, content, mime) {
    try {
      const blob = new Blob([content], { type: (mime || 'application/octet-stream') + ';charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 4000);
      return true;
    } catch (e) { toast('파일을 만들지 못했어', 1800); return false; }
  }
  function tableToTSV(table) {
    const rows = [];
    table.querySelectorAll('tr').forEach(tr => {
      const cells = [];
      tr.querySelectorAll('th,td').forEach(cell => {
        const cl = cell.cloneNode(true);
        cl.querySelectorAll('.katex-mathml').forEach(n => n.remove());
        const t = (cl.textContent || '').replace(/\s+/g, ' ').trim();
        cells.push(t);
      });
      rows.push(cells.join('\t'));
    });
    return rows.join('\n');
  }
  function copyTableFrom(elBtn) {
    const box = elBtn.closest('.table-box');
    const table = box && box.querySelector('table');
    if (!table) return;
    const tsv = tableToTSV(table);
    if (!tsv) { toast('복사할 표 내용이 없어', 1400); return; }
    copyText(tsv).then(ok => toast(ok ? '표를 복사했어 · Excel/Sheets에 붙여넣어줘' : '복사에 실패했어', 1700));
  }

  /* ───────────────────────── 북마크 노트 내보내기 (인쇄용 HTML) ───────────────────────── */
  function exportBookmarksHtml() {
    const list = filteredBookmarks();
    if (!list.length) { toast('내보낼 북마크가 없어', 1800); return; }
    const now = new Date();
    const stamp = dayKey().replace(/-/g, '');
    const title = 'CPA 풀이 오답노트';
    const itemsHtml = list.map((b, i) =>
      `<article class="note">` +
        `<div class="note-meta">${esc(SUBJECT_LABEL[b.subject] || '자유 질문')} · ${esc(b.model || '')} · ${esc(timeLabel(b.createdAt))}` +
          ((b.tags || []).length ? ' · ' + (b.tags || []).map(t => '#' + esc(t)).join(' ') : '') +
        `</div>` +
        `<h2>Q${i + 1}. ${esc(b.questionFull || b.questionPreview || '사진 문제')}</h2>` +
        `<div class="note-ans">${renderMarkdown(b.answer || '')}</div>` +
      `</article>`
    ).join('');
    const html = '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + esc(title) + ' ' + stamp + '</title>' +
      '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css">' +
      '<style>' +
      ':root{color-scheme:light}*{box-sizing:border-box}' +
      'body{margin:0;padding:28px 18px 40px;background:#fff;color:#1c1e30;font-family:-apple-system,BlinkMacSystemFont,"Pretendard","Apple SD Gothic Neo","Noto Sans KR",sans-serif;font-size:14.5px;line-height:1.66}' +
      'header,footer,.note{max-width:760px;margin:0 auto}' +
      'header{margin-bottom:20px;padding-bottom:12px;border-bottom:2px solid #e6e6f4}' +
      'header h1{margin:0 0 4px;font-size:21px;letter-spacing:-.02em}' +
      'header p{margin:0;color:#666a86;font-size:12.5px}' +
      '.note{margin:0 auto 22px;padding:16px 18px;border:1px solid #e6e6f4;border-radius:14px;break-inside:avoid;page-break-inside:avoid}' +
      '.note-meta{font-size:11.5px;color:#4a43c4;background:#ecebff;display:inline-block;padding:2px 9px;border-radius:999px;margin-bottom:8px}' +
      '.note h2{font-size:14.5px;line-height:1.55;margin:0 0 10px;white-space:pre-wrap;word-break:break-word}' +
      '.note-ans h1,.note-ans h2,.note-ans h3{font-size:1.05em;margin:.8em 0 .35em}' +
      '.note-ans p{margin:.5em 0}ul,ol{margin:.4em 0;padding-left:1.3em}' +
      '.note-ans table{border-collapse:collapse;width:100%;font-size:12.5px;margin:.6em 0}' +
      '.note-ans th,.note-ans td{border:1px solid #e6e6f4;padding:5px 8px;text-align:left}' +
      '.note-ans th{background:#f4f3ff;color:#43427f}' +
      '.note-ans blockquote{margin:.5em 0;padding:4px 10px;border-left:3px solid #a9a3ff;background:#f8f7ff}' +
      '.note-ans code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.88em;background:#f1f0fb;border-radius:5px;padding:1px 4px}' +
      '.note-ans pre{background:#25274a;color:#f1f1ff;padding:9px 11px;border-radius:10px;overflow-x:auto;font-size:12px}' +
      '.note-ans .katex-display{margin:.5em 0;overflow-x:auto}' +
      'footer{text-align:center;color:#8f94b0;font-size:11px;margin-top:20px}' +
      '@media print{body{padding:0}.note{border-color:#ccc}.note-ans pre{white-space:pre-wrap}}' +
      '</style></head><body>' +
      '<header><h1>' + esc(title) + '</h1><p>' + now.getFullYear() + '년 ' + (now.getMonth() + 1) + '월 ' + now.getDate() + '일 · ' + list.length + '문제 · CPA 풀이 v' + esc(APP_VERSION) + ' 에서 내보냄</p></header>' +
      itemsHtml +
      '<footer>브라우저 인쇄(Print → PDF로 저장)로 깔끔한 PDF가 돼.</footer></body></html>';
    if (downloadFile('cpa-study-notes-' + stamp + '.html', html, 'text/html')) toast('오답노트 ' + list.length + '문제를 HTML로 내보냈어', 2000);
  }

  /* ───────────────────────── JSON 백업 · 복원 ───────────────────────── */
  function buildBackup(includeKey) {
    const s = Object.assign({}, settings);
    delete s.apiKey;
    if (includeKey) s.apiKey = settings.apiKey || '';
    return {
      app: 'cpa-study',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      includesApiKey: !!includeKey,
      settings: s,
      chats: chats,
      bookmarks: bookmarks,
      usage: usageLog,
      weakness: weaknesses,
      summary: summaries,
    };
  }
  function doBackup() {
    const inc = !!(el('backupIncludeKey') && el('backupIncludeKey').checked);
    const data = buildBackup(inc);
    if (downloadFile('cpa-study-backup-' + dayKey().replace(/-/g, '') + '.json', JSON.stringify(data, null, 2), 'application/json')) {
      toast(inc ? '백업 저장 · API 키 포함 (파일 조심히 보관해)' : '백업 저장 · API 키 제외', 2200);
    }
  }
  function doRestoreFile(file) {
    if (!file) return;
    const fr = new FileReader();
    fr.onload = () => {
      let d;
      try { d = JSON.parse(String(fr.result)); } catch (e) { toast('JSON 파일을 읽지 못했어', 2000); return; }
      if (!d || typeof d !== 'object' || (d.app && d.app !== 'cpa-study')) { toast('CPA 풀이 백업 파일이 아니야', 2000); return; }
      const inChats = Array.isArray(d.chats) ? d.chats.filter(c => c && c.id && Array.isArray(c.messages)) : [];
      const inBms = Array.isArray(d.bookmarks) ? d.bookmarks.filter(b => b && b.id && b.messageId) : [];
      if (!inChats.length && !inBms.length && !d.settings && !d.usage) { toast('복원할 내용이 없어', 1800); return; }
      const msg = '백업을 합칠까?\n대화 ' + inChats.length + '개 · 북마크 ' + inBms.length + '개\n같은 항목은 최신 것으로 덮어써. 화면 설정도 백업 값으로 바뀔 수 있어.';
      if (!window.confirm(msg)) return;
      let addedC = 0, updC = 0;
      for (const c of inChats) {
        const i = chats.findIndex(x => x.id === c.id);
        if (i < 0) { chats.push(c); addedC++; }
        else if ((c.updatedAt || 0) > (chats[i].updatedAt || 0)) { chats[i] = c; updC++; }
      }
      let addedB = 0;
      for (const b of inBms) {
        if (!bookmarks.some(x => x.id === b.id)) { bookmarks.push(normalizeBookmark(b)); addedB++; }
      }
      bookmarks.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      // v1.2.4: 약점·요약집도 합치기 복원
      if (Array.isArray(d.weakness)) {
        for (const w of d.weakness) {
          if (w && w.id && w.text && !weaknesses.some(x => x.id === w.id)) weaknesses.push(w);
        }
        saveWeakness();
      }
      if (Array.isArray(d.summary)) {
        for (const s of d.summary) {
          if (s && s.id && (s.md || s.text) && !summaries.some(x => x.id === s.id)) summaries.push(s);
        }
        saveSummary();
      }
      if (d.usage && d.usage.days && typeof d.usage.days === 'object') {
        for (const k of Object.keys(d.usage.days)) {
          const inc = d.usage.days[k];
          if (!inc || typeof inc !== 'object') continue;
          const cur = usageLog.days[k];
          if (!cur || (Number(inc.cost) || 0) > (cur.cost || 0)) {
            usageLog.days[k] = { cost: Number(inc.cost) || 0, calls: Number(inc.calls) || 0, input: Number(inc.input) || 0, output: Number(inc.output) || 0 };
          }
        }
      }
      if (d.usage && Number(d.usage.budget) > 0) usageLog.budget = Number(d.usage.budget);
      if (d.settings && typeof d.settings === 'object') {
        const keepKey = settings.apiKey;
        const inS = d.settings;
        ['model', 'effort', 'subject', 'subjectAuto', 'webSearch', 'weaknessAuto', 'customModels', 'maxTokens', 'effortAll', 'autoModel', 'noEffortModels', 'noUsageModels', 'noSearchModels', 'theme', 'fontSize', 'mode', 'baseUrl', 'enhance', 'detail', 'calcTool', 'noToolModels'].forEach(k => {
          if (inS[k] !== undefined) settings[k] = inS[k];
        });
        if (inS.apiKey && !keepKey) settings.apiKey = inS.apiKey;
        settings.apiKey = settings.apiKey || keepKey || '';
        if (!Array.isArray(settings.customModels)) settings.customModels = [];
        if (!Array.isArray(settings.noEffortModels)) settings.noEffortModels = [];
        if (!Array.isArray(settings.noUsageModels)) settings.noUsageModels = [];
        if (!Array.isArray(settings.noSearchModels)) settings.noSearchModels = [];
        if (!Array.isArray(settings.noToolModels)) settings.noToolModels = [];
        if (typeof settings.calcTool !== 'boolean') settings.calcTool = true;
        if (EFFORT_MODES.indexOf(settings.effort) === -1) settings.effort = 'light';
        if (typeof settings.webSearch !== 'boolean') settings.webSearch = false;
        if (typeof settings.weaknessAuto !== 'boolean') settings.weaknessAuto = false;
        if (typeof settings.subjectAuto !== 'boolean') settings.subjectAuto = true;
        if (!SUBJECT_LABEL[settings.subject]) settings.subject = 'inter';
        if (settings.theme !== 'dark' && settings.theme !== 'system') settings.theme = 'light';
        if (['small', 'normal', 'large'].indexOf(settings.fontSize) === -1) settings.fontSize = 'normal';
        if (settings.mode !== 'grade' && settings.mode !== 'hint') settings.mode = '';
        if (ENHANCE_MODES.indexOf(settings.enhance) === -1) settings.enhance = 'auto';
        if (DETAIL_MODES.indexOf(settings.detail) === -1) settings.detail = 'raw';
      }
      if (!currentId || !chats.some(c => c.id === currentId)) {
        currentId = chats.length ? chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id : null;
      }
      saveChats(); saveBookmarks(); saveUsage(); saveSettings();
      applyTheme(); renderChips(); renderSubject(); renderModes(); renderAll(); renderCostUI(); updateBmCount(); renderDisplaySettings(); updateToolBadges(); renderSearchUI();
      if (!drawerEl.hidden) renderDrawer();
      toast('복원 완료 · 대화 +' + addedC + ' · 북마크 +' + addedB, 2600);
    };
    fr.onerror = () => toast('파일을 읽지 못했어', 1800);
    fr.readAsText(file);
  }

  /* ───────────────────────── 이벤트 바인딩 ───────────────────────── */
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => legacyCopy(text));
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function bindEvents() {
    // 상단
    el('btnMenu').addEventListener('click', openDrawer);
    el('btnNew').addEventListener('click', newChat);
    el('btnSettings').addEventListener('click', openSettings);
    el('drawerNew').addEventListener('click', newChat);
    chatMetaEl.addEventListener('click', (e) => { e.stopPropagation(); toggleCostPopover(); });
    el('costPopClose').addEventListener('click', () => toggleCostPopover(false));

    // 모델 칩
    modelChips.addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      settings.model = b.dataset.model;
      saveSettings();
      renderChips();
      updateHeader();
    });

    // 과목 seg
    subjectSeg.addEventListener('click', (e) => {
      const b = e.target.closest('.seg-btn');
      if (!b) return;
      setSubject(b.dataset.subject);
    });
    effortSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-effort]');
      if (!b) return;
      settings.effort = b.dataset.effort;
      saveSettings();
      renderEffortUI();
      toast('추론 강도: ' + (settings.effort === 'none' ? '끔' : settings.effort), 1300);
    });

    // (v1.2.4) 풀이 모드 칩 제거: “채점해줘”·“힌트만”은 말로 요청하고 시스템 프롬프트 한 줄로 처리
    if (modeChipsEl) modeChipsEl.addEventListener('click', (e) => {
      const b = e.target.closest('.mode-chip');
      if (!b) return;
      toggleMode(b.dataset.mode);
    });

    // 도구 (모드바 + 드로어)
    el('dtoolFlash').addEventListener('click', openFlashcards);
    el('dtoolWeak').addEventListener('click', () => { closeDrawer(); openWeakness(); });
    el('dtoolSummary').addEventListener('click', () => { closeDrawer(); openSummary(); });
    el('dtoolExport').addEventListener('click', () => { closeDrawer(); exportBookmarksHtml(); });

    // ⚠️ 함정 모달
    weakBody.addEventListener('click', (e) => {
      const del = e.target.closest('[data-weakdel]');
      if (!del) return;
      removeWeakness(del.dataset.weakdel);
      renderWeakness();
      updateToolBadges();
      toast('함정을 지웠어', 1200);
    });
    el('weakClearAll').addEventListener('click', () => {
      if (!weaknesses.length) { toast('지울 함정이 없어'); return; }
      if (!window.confirm('자주 헷갈리는 함정을 모두 지울까?')) return;
      weaknesses = []; saveWeakness(); renderWeakness(); updateToolBadges(); toast('함정을 모두 지웠어', 1300);
    });

    // 📚 내 요약집 모달
    sumFilters.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sumfilter]');
      if (!b) return;
      sumFilter = b.dataset.sumfilter || 'all';
      renderSummary();
    });
    sumSearch.addEventListener('input', () => { sumQuery = sumSearch.value || ''; renderSummary(); });
    sumSearch.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    sumBody.addEventListener('click', (e) => {
      const del = e.target.closest('[data-sumdel]');
      if (!del) return;
      removeSummary(del.dataset.sumdel);
      renderSummary();
      updateToolBadges();
      toast('요약집에서 뺐어', 1200);
    });

    // 🔍 검산 모달
    verifyPick.addEventListener('click', (e) => {
      const b = e.target.closest('[data-verifymodel]');
      if (!b || !verifyState) return;
      const model = b.dataset.verifymodel;
      const m = msgById(verifyState.msgId);
      if (!m) return;
      if (m.verify && m.verify.pending) return;
      if (verifyState.model === model && m.verify && m.verify.content) return;
      verifyState.error = null;
      if (m.verify && m.verify.content && m.verify.model === model) { verifyState.model = model; renderVerifyModal(); return; }
      startVerify(verifyState.msgId, model);
    });

    // 드로어: 과목별 모아보기 필터
    chatFiltersEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-chatfilter]');
      if (!b) return;
      chatFilter = b.dataset.chatfilter || 'all';
      renderChatList();
    });

    // 음성 질문
    el('btnMic').addEventListener('click', toggleVoice);

    // 입력
    inputEl.addEventListener('input', () => { autoGrow(); updateSendBtn(); scheduleDraftTextSave(); });
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        if (!coarse) {
          e.preventDefault();
          if (!streaming) sendCurrent();
        }
      }
    });
    inputEl.addEventListener('paste', (e) => {
      const items = Array.from((e.clipboardData && e.clipboardData.items) || []).filter(it => it.type && it.type.indexOf('image/') === 0);
      if (!items.length) return;
      e.preventDefault();
      const files = items.map(it => it.getAsFile()).filter(Boolean);
      addImageFiles(files);
    });
    btnSend.addEventListener('click', () => {
      if (streaming) {
        if (stopStreamFn) stopStreamFn();
        return;
      }
      sendCurrent();
    });

    // 사진: 카메라(인앱 getUserMedia 우선 → 실패 시 시스템 카메라 label/input 폴백) / 갤러리(native label for=fileInput)
    const camLabel = el('btnCamera');
    camLabel.addEventListener('click', (e) => { e.preventDefault(); openLiveCamera(); });
    camLabel.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLiveCamera(); } });
    camShutter.addEventListener('click', captureFromVideo);
    camClose.addEventListener('click', closeLiveCamera);
    camCancel.addEventListener('click', closeLiveCamera);
    cameraInput.addEventListener('change', () => {
      const files = Array.from(cameraInput.files || []);
      cameraInput.value = '';
      if (!camModal.hidden) closeLiveCamera();
      if (files.length) addImageFiles(files);
    });
    cameraInput.addEventListener('cancel', () => {
      if (!camModal.hidden) closeLiveCamera();
      toast('촬영이 취소됐어', 1500);
    });
    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
      if (!camModal.hidden) closeLiveCamera();
      if (files.length) addImageFiles(files);
    });
    attachRow.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm) {
        pendingImages.splice(Number(rm.dataset.rm), 1);
        renderAttachments();
        updateSendBtn();
        persistPendingNow();
        return;
      }
      const lb = e.target.closest('[data-label]');
      if (lb) {
        const it = pendingImages[Number(lb.dataset.label)];
        if (it) {
          const cur = IMAGE_LABELS.indexOf(it.label);
          it.label = IMAGE_LABELS[(cur + 1) % IMAGE_LABELS.length];
          renderAttachments();
          persistPendingNow();
          toast('사진 라벨: ' + it.label, 1100);
        }
        return;
      }
      const rot = e.target.closest('[data-rot]');
      if (rot) { rotatePendingAt(Number(rot.dataset.rot)); return; }
      const cr = e.target.closest('[data-crop]');
      if (cr) openCrop(Number(cr.dataset.crop));
    });
    // 사진 보정 미리보기 칩 (선명화 ON / 흑백 스캔 / 원본) + 90° 회전
    enhanceBarSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-emode]');
      if (b) setPendingModeAll(b.dataset.emode);
    });
    enhanceRot.addEventListener('click', rotateLastPending);

    // 사진 자르기 오버레이
    cropCanvas.addEventListener('pointerdown', cropPointerDown);
    cropCanvas.addEventListener('pointermove', cropPointerMove);
    cropCanvas.addEventListener('pointerup', cropPointerUp);
    cropCanvas.addEventListener('pointercancel', cropPointerUp);
    el('cropReset').addEventListener('click', cropReset);
    el('cropApply').addEventListener('click', applyCrop);
    el('cropCancel').addEventListener('click', closeCrop);
    el('cropClose').addEventListener('click', closeCrop);

    // 메시지 영역: 복사·다시 풀기·북마크·재시도·사진 확대·후속 질문·2모델 비교·단계 체크·검산
    messagesEl.addEventListener('click', (e) => {
      const stepOk = e.target.closest('[data-step-ok]');
      if (stepOk) { const node = stepOk.closest('.msg'); const m = node && msgById(node.getAttribute('data-id')); if (m) handleStepOk(node, m, stepOk.dataset.stepOk); return; }
      const stepConf = e.target.closest('[data-step-conf]');
      if (stepConf) { const node = stepConf.closest('.msg'); const m = node && msgById(node.getAttribute('data-id')); if (m) handleStepConf(node, m, stepConf.dataset.stepConf); return; }
      const stepSum = e.target.closest('[data-step-sum]');
      if (stepSum) { const node = stepSum.closest('.msg'); const m = node && msgById(node.getAttribute('data-id')); if (m) handleStepSum(node, m, stepSum.dataset.stepSum); return; }
      const paraSum = e.target.closest('[data-para-sum]');
      if (paraSum) { e.stopPropagation(); const node = paraSum.closest('.msg'); const m = node && msgById(node.getAttribute('data-id')); if (m) handleParaSum(node, m, paraSum.dataset.paraSum, paraSum); return; }
      const verifyBtn = e.target.closest('[data-verify]');
      if (verifyBtn) { openVerify(verifyBtn.dataset.verify); return; }
      const fuBtn = e.target.closest('[data-followup]');
      if (fuBtn) { sendQuickText(fuBtn.dataset.followup); return; }
      const cmpBtn = e.target.closest('[data-compare]');
      if (cmpBtn) { openCompare(cmpBtn.dataset.compare); return; }
      const copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        const chat = getCurrentChat();
        const m = chat && chat.messages.find(x => x.id === copyBtn.dataset.copy);
        if (m) copyText(m.content || '').then(ok => toast(ok ? '답변을 복사했어' : '복사에 실패했어', 1500));
        return;
      }
      const regenBtn = e.target.closest('[data-regen]');
      if (regenBtn) {
        regenerateAssistant(regenBtn.dataset.regen);
        return;
      }
      const bmBtn = e.target.closest('[data-bookmark]');
      if (bmBtn) {
        toggleBookmark(bmBtn.dataset.bookmark);
        return;
      }
      const retryBtn = e.target.closest('[data-retry]');
      if (retryBtn) {
        retryAssistant(retryBtn.dataset.retry);
        return;
      }
      const img = e.target.closest('.bubble-images img');
      if (img) {
        lightboxImg.src = img.src;
        lightbox.hidden = false;
      }
    });
    lightbox.addEventListener('click', () => { lightbox.hidden = true; lightboxImg.src = ''; });

    // 스크롤 고정
    chatScroll.addEventListener('scroll', () => { stickBottom = isNearBottom(); }, { passive: true });
    window.addEventListener('resize', () => fitDisplayMath(messagesEl));

    // 환영 화면 예시
    el('examples').addEventListener('click', (e) => {
      const b = e.target.closest('.example');
      if (!b) return;
      setSubject(b.dataset.subject || 'inter', { auto: true });
      inputEl.value = b.dataset.text || '';
      autoGrow();
      updateSendBtn();
      scheduleDraftTextSave();
      inputEl.focus();
    });
    el('welcomeSettings').addEventListener('click', openSettings);

    // 닫기 (드로어/설정/북마크/새 모달) + 표 복사
    document.addEventListener('click', (e) => {
      const tc = e.target.closest('[data-tablecopy]');
      if (tc) { copyTableFrom(tc); return; }
      const c = e.target.closest('[data-close]');
      if (c) {
        if (c.dataset.close === 'drawer') closeDrawer();
        else if (c.dataset.close === 'settings') closeSettings();
        else if (c.dataset.close === 'bookmark') closeBookmarkDetail();
        else if (c.dataset.close === 'flash') closeFlashcards();
        else if (c.dataset.close === 'compare') closeCompare();
        else if (c.dataset.close === 'weak') closeWeakness();
        else if (c.dataset.close === 'summary') closeSummary();
        else if (c.dataset.close === 'verify') closeVerify();
      }
    });
    document.addEventListener('click', (e) => {
      if (costPopover.hidden) return;
      if (e.target.closest('#costPopover') || e.target.closest('#chatMeta')) return;
      toggleCostPopover(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!camModal.hidden) { closeLiveCamera(); return; }
      if (!cropModal.hidden) { closeCrop(); return; }
      if (!compareModal.hidden) { closeCompare(); return; }
      if (!verifyModal.hidden) { closeVerify(); return; }
      if (!weakModal.hidden) { closeWeakness(); return; }
      if (!summaryModal.hidden) { closeSummary(); return; }
      if (!flashModal.hidden) { closeFlashcards(); return; }
      if (!bookmarkModal.hidden) { closeBookmarkDetail(); return; }
      if (!costPopover.hidden) { toggleCostPopover(false); return; }
      if (!lightbox.hidden) { lightbox.hidden = true; lightboxImg.src = ''; return; }
      if (!settingsModal.hidden) { closeSettings(); return; }
      if (!drawerEl.hidden) closeDrawer();
    });

    // 드로어 탭·검색·북마크
    drawerEl.querySelectorAll('.dtab').forEach(t => {
      t.addEventListener('click', () => { drawerTab = t.dataset.dtab; renderDrawer(); });
    });
    drawerSearch.addEventListener('input', () => { drawerQuery = drawerSearch.value || ''; renderDrawer(); });
    drawerSearch.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    drawerSearchClear.addEventListener('click', () => {
      drawerQuery = '';
      drawerSearch.value = '';
      renderDrawer();
      drawerSearch.focus();
    });
    bmFiltersEl.addEventListener('click', (e) => {
      const f = e.target.closest('.bm-filter');
      if (!f) return;
      if (f.id === 'bmDueChip') { bmDueOnly = !bmDueOnly; renderBookmarks(); return; }
      bmFilter = f.dataset.bmfilter || 'all';
      renderBookmarks();
    });
    bmTagFiltersEl.addEventListener('click', (e) => {
      const t = e.target.closest('[data-bmtagfilter]');
      if (!t) return;
      bmTagFilter = t.dataset.bmtagfilter || 'all';
      renderBookmarks();
    });
    bmListEl.addEventListener('click', (e) => {
      const rev = e.target.closest('[data-bmreview]');
      if (rev) { e.stopPropagation(); if (rev.dataset.bmreview === 'done') reviewDone(rev.dataset.bmid); else reviewAgain(rev.dataset.bmid); return; }
      const del = e.target.closest('[data-bmdel]');
      if (del) { e.stopPropagation(); removeBookmark(del.dataset.bmdel); return; }
      const open = e.target.closest('[data-bmopen]');
      if (open) openBookmarkDetail(open.dataset.bmopen);
    });
    el('bmGoChat').addEventListener('click', goBookmarkChat);
    el('bmRemove').addEventListener('click', () => {
      if (!bmDetailId) return;
      removeBookmark(bmDetailId);
      closeBookmarkDetail();
      toast('북마크를 뺐어', 1400);
    });
    // 북마크 상세 안의 복습·태그 버튼 (매번 다시 그려지므로 위임)
    el('bmDetailBody').addEventListener('click', (e) => {
      const rev = e.target.closest('[data-bmreview]');
      if (rev) {
        if (rev.dataset.bmreview === 'done') reviewDone(rev.dataset.bmid);
        else reviewAgain(rev.dataset.bmid);
        return;
      }
      const rm = e.target.closest('[data-bmtagrm]');
      if (rm && bmDetailId) { removeBookmarkTag(bmDetailId, rm.dataset.bmtagrm); return; }
      const add = e.target.closest('#bmTagAdd');
      if (add && bmDetailId) { const inp = el('bmTagInput'); if (inp) addBookmarkTags(bmDetailId, inp.value); return; }
    });
    el('bmDetailBody').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target && e.target.id === 'bmTagInput' && !e.isComposing) {
        e.preventDefault();
        if (bmDetailId) addBookmarkTags(bmDetailId, e.target.value);
      }
    });

    // 대화 목록
    chatListEl.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        e.stopPropagation();
        const id = del.dataset.del;
        const c = chats.find(x => x.id === id);
        if (!c) return;
        if (!window.confirm('이 대화를 삭제할까? "' + (c.title || '새 대화') + '"')) return;
        c.messages.forEach(m => { if (m && m.id) idbDel(SENT_IMG_STORE, m.id); });
        chats = chats.filter(x => x.id !== id);
        if (currentId === id) {
          currentId = null;
          try { localStorage.removeItem(LS_CURRENT); } catch (err) { /* ignore */ }
        }
        saveChats();
        renderAll();
        renderDrawer();
        return;
      }
      const open = e.target.closest('[data-open]');
      if (open) switchChat(open.dataset.open);
    });
    el('btnClearAll').addEventListener('click', () => {
      if (!chats.length) { toast('지울 대화가 없어'); return; }
      if (!window.confirm('모든 대화 기록을 삭제할까? 되돌릴 수 없어.')) return;
      chats = [];
      currentId = null;
      try { localStorage.removeItem(LS_CHATS); localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
      idbClear(SENT_IMG_STORE);
      renderAll();
      closeDrawer();
      toast('대화 기록을 모두 지웠어');
    });

    // 설정 필드
    setKey.addEventListener('input', () => { settings.apiKey = setKey.value.trim(); saveSettings(); });
    el('btnShowKey').addEventListener('click', () => {
      const show = setKey.type === 'password';
      setKey.type = show ? 'text' : 'password';
      el('btnShowKey').textContent = show ? '숨기기' : '보기';
    });
    setBase.addEventListener('input', () => { settings.baseUrl = setBase.value.trim() || DEFAULT_BASE; saveSettings(); });
    setMaxTokens.addEventListener('input', () => { settings.maxTokens = setMaxTokens.value.trim(); saveSettings(); });
    setEffortAll.addEventListener('change', () => { settings.effortAll = setEffortAll.checked; saveSettings(); });
    setAutoModel.addEventListener('change', () => { settings.autoModel = setAutoModel.checked; saveSettings(); });
    if (setCalcTool) setCalcTool.addEventListener('change', () => {
      settings.calcTool = setCalcTool.checked;
      saveSettings();
      toast(settings.calcTool ? '🧮 계산·검산 도구(tools) 켜짐' : '계산·검산 도구 꺼짐 — 일반 텍스트로만 답해', 1600);
    });
    if (setAutoSubject) setAutoSubject.addEventListener('change', () => {
      settings.subjectAuto = setAutoSubject.checked;
      saveSettings();
      toast(settings.subjectAuto ? '과목 자동 분류 켜짐 — 보내는 질문으로 과목을 골라' : '과목 자동 분류 꺼짐 — 고른 과목을 유지해', 1600);
    });
    // 🌐 최신 개정 웹검색 토글 (상단 과목바 옆 + 설정 스위치)
    if (btnWebSearch) btnWebSearch.addEventListener('click', toggleWebSearch);
    if (setWebSearchBox) setWebSearchBox.addEventListener('change', () => setWebSearch(setWebSearchBox.checked));
    if (setWeaknessAutoBox) setWeaknessAutoBox.addEventListener('change', () => setWeaknessAuto(setWeaknessAutoBox.checked));
    el('btnTest').addEventListener('click', testConnection);
    el('btnAddModel').addEventListener('click', addCustomModel);
    setCustomModel.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomModel(); } });

    // 화면 설정 (테마·글자 크기)
    el('themeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-theme]');
      if (b) setThemeMode(b.dataset.theme);
    });
    el('fontSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-font]');
      if (b) setFontSizeMode(b.dataset.font);
    });
    el('setEnhanceSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-enhance]');
      if (b) setEnhanceMode(b.dataset.enhance);
    });
    // 답변 스타일 토글 (상단 바 + 설정 둘 다)
    [detailSeg, el('setDetailSeg')].forEach(seg => {
      if (!seg) return;
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-detail]');
        if (b) setDetailMode(b.dataset.detail);
      });
    });

    // 비용 대시보드 예산 저장 (매번 다시 그려지므로 위임)
    el('setCostBox').addEventListener('click', (e) => {
      if (e.target.closest('#btnSaveBudget')) saveBudget();
    });
    el('setCostBox').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target && e.target.id === 'setBudget') { e.preventDefault(); saveBudget(); }
    });

    // 백업 · 복원
    el('btnBackup').addEventListener('click', doBackup);
    el('btnRestore').addEventListener('click', () => { el('restoreInput').value = ''; el('restoreInput').click(); });
    el('restoreInput').addEventListener('change', () => {
      const f = (el('restoreInput').files || [])[0];
      el('restoreInput').value = '';
      if (f) doRestoreFile(f);
    });
    customModelsEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-rmmodel]');
      if (!b) return;
      const id = b.dataset.rmmodel;
      settings.customModels = settings.customModels.filter(x => x !== id);
      if (settings.model === id) settings.model = 'gpt-6.3-astra';
      saveSettings();
      renderCustomModels();
      renderChips();
      updateHeader();
    });
    el('btnClearChatsSettings').addEventListener('click', () => {
      if (!chats.length) { toast('지울 대화가 없어'); return; }
      if (!window.confirm('모든 대화 기록을 삭제할까? 되돌릴 수 없어.')) return;
      chats = [];
      currentId = null;
      try { localStorage.removeItem(LS_CHATS); localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
      idbClear(SENT_IMG_STORE);
      saveChats();
      renderAll();
      toast('대화 기록을 모두 지웠어');
    });

    // 플래시카드 (탭 뒤집기 · 버튼 · 스와이프)
    el('flashFlip').addEventListener('click', flashFlip);
    el('flashPrev').addEventListener('click', () => flashMove(-1));
    el('flashNext').addEventListener('click', () => flashMove(1));
    el('flashCard').addEventListener('click', () => {
      if (Date.now() - flashLastSwipe < 380) return; // 스와이프 직후 생기는 click은 무시
      flashFlip();
    });
    el('flashCard').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flashFlip(); }
      if (e.key === 'ArrowLeft') flashMove(-1);
      if (e.key === 'ArrowRight') flashMove(1);
    });
    (function () {
      let sx = 0, sy = 0;
      const stage = el('flashStage');
      stage.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; });
      stage.addEventListener('pointerup', (e) => {
        const dx = e.clientX - sx, dy = e.clientY - sy;
        if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          flashLastSwipe = Date.now();
          flashMove(dx < 0 ? 1 : -1);
        }
      });
    })();

    // 2모델 비교
    el('cmpPick').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cmpmodel]');
      if (!b || !cmp) return;
      const model = b.dataset.cmpmodel;
      if (cmp.ctrl) { toast('비교 답변 받는 중이야', 1300); return; }
      if (model === cmp.modelB && cmp.modelB) {
        const chat = chats.find(c => c.id === cmp.chatId);
        const aMsg = chat && chat.messages.find(x => x.id === cmp.msgId);
        if (aMsg && aMsg.compare && aMsg.compare.model === model && aMsg.compare.content && !aMsg.compare.error && !aMsg.compare.pending) return;
      }
      startCompare(cmp.msgId, model);
    });
    el('cmpTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cmptab]');
      if (!b || !cmp) return;
      cmp.side = b.dataset.cmptab === 'b' ? 'b' : 'a';
      const chat = chats.find(c => c.id === cmp.chatId);
      const aMsg = chat && chat.messages.find(x => x.id === cmp.msgId);
      if (aMsg) renderCompareCols(aMsg);
    });
    el('cmpGrid').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cmpcopy]');
      if (!b || !cmp) return;
      const chat = chats.find(c => c.id === cmp.chatId);
      const aMsg = chat && chat.messages.find(x => x.id === cmp.msgId);
      if (!aMsg) return;
      const text = b.dataset.cmpcopy === 'b' ? ((aMsg.compare && aMsg.compare.content) || '') : (aMsg.content || '');
      if (!text) { toast('복사할 답변이 아직 없어', 1300); return; }
      copyText(text).then(ok => toast(ok ? '답변을 복사했어' : '복사에 실패했어', 1400));
    });

    // 설치 프롬프트
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstall = e;
      btnInstall.hidden = false;
    });
    btnInstall.addEventListener('click', async () => {
      if (!deferredInstall) return;
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (e) { /* ignore */ }
      deferredInstall = null;
      btnInstall.hidden = true;
    });
    window.addEventListener('appinstalled', () => { btnInstall.hidden = true; toast('홈 화면에 설치됐어!'); });

    // v1.2.6: 앱을 닫거나 화면이 가려질 때 초안 글자·사진을 즉시 저장 (카메라 가고 돌아와도 유지)
    const flushDraftNow = () => {
      try { saveDraftTextNow(); } catch (e) { /* ignore */ }
      try { persistPendingNow(); } catch (e) { /* ignore */ }
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushDraftNow();
    });
    window.addEventListener('pagehide', flushDraftNow);
    window.addEventListener('beforeunload', flushDraftNow);
    window.addEventListener('blur', () => { try { saveDraftTextNow(); } catch (e) { /* ignore */ } });

    // 다른 탭에서 바뀐 내용 반영
    window.addEventListener('storage', (e) => {
      if (e.key !== LS_CHATS || streaming) return;
      chats = loadChats();
      if (currentId && !chats.some(c => c.id === currentId)) currentId = null;
      renderAll();
    });
  }

  /* ───────────────────────── 서비스 워커 ───────────────────────── */
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
        try { reg.update(); } catch (e) { /* ignore */ }
      }).catch(() => { /* ignore */ });
    });
  }

  /* ───────────────────────── 시작 ───────────────────────── */
  function init() {
    chats = chats.filter(c => c.messages && c.messages.length);
    if (!currentId || !chats.some(c => c.id === currentId)) {
      currentId = chats.length ? chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id : null;
    }
    applyTheme();
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = () => { if (settings.theme === 'system') applyTheme(); };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
    bindEvents();
    renderChips();
    renderSubject();
    renderModes();
    renderAll();
    updateBmCount();
    renderDisplaySettings();
    renderCostUI();
    renderSearchUI();
    renderWeaknessAutoUI();
    updateToolBadges();
    closeLiveCamera();
    if (chats.length) scrollBottom(true);
    // v1.2.6: 나갔다 들어와도 질문 글자·대기 사진 복원 + 용량으로 비운 대화 사진 되살리기
    restoreDraftOnInit();
    hydrateOffloadedImages();
    registerSW();
    // 진단·테스트용
    window.__cpa = {
      version: APP_VERSION,
      renderMarkdown: renderMarkdown,
      state: () => ({ settings: settings, chats: chats, currentId: currentId, bookmarks: bookmarks, usage: usageLog, weaknesses: weaknesses, summaries: summaries }),
      cropState: () => crop ? { rect: Object.assign({}, crop.rect), dispW: crop.dispW, dispH: crop.dispH, iw: crop.iw, ih: crop.ih } : null,
      dueCount: dueCount,
      enhanceDocumentImage: enhanceDocumentImage,
      enhanceImageData: enhanceImageData,
      systemPromptFor: systemPromptFor,
      systemPrompt: () => systemPromptFor(settings.subject, settings.detail),
      prompts: SYSTEM_PROMPTS,
      searchPrompts: SEARCH_PROMPTS,
      searchPrompt: () => searchPromptFor(settings.subject),
      classifySubject: classifySubject,
      kindOfSubject: kindOfSubject,
      webSearchActive: (m) => webSearchActive(m),
      models: () => MODEL_PRESETS.map(m => ({ id: m.id, hint: m.hint, price: m.price.slice() })),
      calcTools: () => CALC_TOOLS,
      runCalcExpression: runCalcExpression,
      apiEffort: apiEffort,
      recommend: () => ({ calc: Object.assign({}, RECOMMEND.calc), audit: Object.assign({}, RECOMMEND.audit) }),
      priceFor: priceFor,
      pending: () => pendingImages.map(it => ({ id: it.id, mode: it.mode, rot: it.rot, label: it.label, width: it.width, height: it.height, ms: it.ms, url: it.url, base: it.base })),
      draft: () => ({ text: readStoredDraft(), inflight: inFlightSend ? { id: inFlightSend.id, committed: inFlightSend.committed } : null }),
      weaknesses: () => weaknesses.map(w => Object.assign({}, w)),
      summaries: () => summaries.map(s => Object.assign({}, s)),
      replayHook: (fn) => fn(),
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

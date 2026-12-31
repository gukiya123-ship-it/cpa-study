/* CPA 풀이 v1.4.0 — GPT 앱 스타일 초경량 AI 채팅 PWA
 * - API 키는 이 브라우저의 localStorage에만 저장한다 (코드·저장소에 하드코딩 없음).
 * - OpenAI 호환 POST {baseUrl}/chat/completions · 스트리밍 SSE + 비스트리밍 폴백.
 * - 기본('강사(기본)' 모드)은 CPA 2차 시험 전문 AI 강사 통합 프롬프트 22개 항목 원문을 system 맨 앞에 넣는다.
 *   설정에서 '쌩(없음)'으로 바꾸면 강사 프롬프트 없이 질문·사진을 그대로 보낸다.
 *   어느 모드든 프로젝트 지침·맞춤형 지침·메모리는 직접 넣었을 때만 그 뒤에 붙는다.
 * - v1.4.0 오답 부검: 틀린 풀이·답안 사진을 보내면 AI가 '처음 틀린 줄 + 원인 1개'만 판정하고
 *   오답 노트(cpaStudy.postmortems.v1)에 저장·조회·복습(맞힘 2번=졸업)할 수 있다.
 * - v1.4.0 안정성: 연결 45초 제한 · 스트림 120초 무응답 제한 · 400 폴백/재시도 횟수 분리 · 스트림 파싱 보강.
 */
(function () {
  'use strict';

  /* ───────────────────────── 상수 ───────────────────────── */
  const APP_VERSION = '1.4.0';
  const LS_SETTINGS = 'cpaStudy.settings.v1';
  const LS_CHATS = 'cpaStudy.chats.v1';
  const LS_CURRENT = 'cpaStudy.current.v1';
  const LS_DRAFT = 'cpaStudy.draft.v1';
  const LS_INFLIGHT = 'cpaStudy.draftInflight.v1';
  const LS_MIG = 'cpaStudy.migrated.v130.gptClone';
  const LS_MIG134 = 'cpaStudy.migrated.v134.unorouter';
  const LS_MIG135 = 'cpaStudy.migrated.v135.instructorPrompt';
  const LS_POSTMORTEMS = 'cpaStudy.postmortems.v1';
  const CONNECT_TIMEOUT_MS = 45000;    // 응답 헤더가 올 때까지 기다리는 최대 시간
  const STREAM_IDLE_TIMEOUT_MS = 120000; // 스트림에서 다음 조각이 올 때까지 기다리는 최대 시간
  let connectTimeoutMs = CONNECT_TIMEOUT_MS;
  let streamIdleTimeoutMs = STREAM_IDLE_TIMEOUT_MS;
  // 오답 부검 원인 1개 (5개 중 하나 · 확정할 수 없으면 '보류')
  const PM_CAUSES = ['개념 부족', '문제 오독', '계산 실수', '시간 부족', '보류'];
  const PM_CAUSE_CLASS = { '개념 부족': 'concept', '문제 오독': 'misread', '계산 실수': 'calc', '시간 부족': 'time', '보류': 'hold' };
  const PM_MAX = 500;                  // 오답 노트 최대 개수 (초과 시 오래된 것부터 정리)
  const LS_PROJECTS = 'cpaStudy.projects.v1';
  const LS_PENDING_PROJECT = 'cpaStudy.pendingProject.v1';
  const LS_MEMORIES = 'cpaStudy.memories.v1';
  const MAX_MEMORIES = 100;
  const MAX_MEMORY_CHARS = 300;
  // v1.3.4: 기본 API 주소를 UnoRouter로 교체 (이전 APIMaster 주소는 설정에서 복원 가능)
  const DEFAULT_BASE = 'https://api.unorouter.com/v1';
  const LEGACY_BASE = 'https://apimaster.ai/v1';
  const HISTORY_LIMIT = 16;
  const MAX_IMAGES = 4;
  const MAX_IMAGE_SIDE = 2048;
  const IMAGE_QUALITY = 0.92;
  const CACHE_RATE = 0.1;
  const APIMASTER_FEE = 1.05; // APIMaster(구) 호출에만 5% 수수료
  const APIMASTER_CACHE_RATE = 0.1;
  const UNOROUTER_CACHE_RATE = 0.05; // UnoRouter gpt-6.3-astra/6.2-sol 캐시 읽기 = 입력가의 0.05x
  const DRAFT_DB = 'cpaStudyDraftDB';
  const DB_VERSION = 2;
  const DRAFT_STORE = 'kv';
  const SENT_IMG_STORE = 'sentImages';
  const PROJECT_FILE_STORE = 'projectFiles';
  const MAX_FILES = 4;
  const MAX_FILE_CHARS = 12000;       // 텍스트 파일 1개 최대 글자
  const MAX_FILE_TOTAL_CHARS = 24000; // 메시지 1개에 붙인 파일 전체 최대 글자
  const MAX_PROJECT_FILES = 5;
  const MAX_PROJECT_FILE_CHARS = 12000;
  const MAX_CONTEXT_CHARS = 30000;    // 프로젝트 system 컨텍스트 최대 글자

  const MODELS = [
    { id: 'gpt-6.3-astra', hint: '기본 · 최고 품질' },
    { id: 'gpt-6.2-sol', hint: '가성비 · 빠름' },
  ];
  const EFFORTS = ['light', 'medium', 'high', 'xhigh'];
  // APIMaster gpt-6.3-astra는 reasoning_effort "light"를 400으로 거부해서 실제 전송은 low로 매핑
  function apiEffort(e) { return e === 'light' ? 'low' : e; }
  // UnoRouter(auto 최저가 그룹) 실측 단가 — USD / 1M 토큰 (입력, 출력), 수수료 없음
  // 2026-12-27 실호출: astra 0.036x 그룹 $0.288/$1.44 · sol 0.029x 그룹 $0.058/$0.290 (APIMaster 실청구의 약 0.66배·0.51배)
  const PRICES = {
    'gpt-6.3-astra': [0.288, 1.44],
    'gpt-6.2-sol': [0.058, 0.290],
  };
  // 이전 APIMaster 주소로 되돌렸을 때 쓰는 공개 단가 (실청구는 ×1.05)
  const PRICES_APIMASTER = {
    'gpt-6.3-astra': [0.4172, 2.0860],
    'gpt-6.2-sol': [0.1073, 0.5366],
  };
  // 계산 검산 도구: 입력 토큰을 부풀리지 않는 최소 영문 스키마 (짧은 설명·1개 인자)
  const CALC_TOOL = [{
    type: 'function',
    function: {
      name: 'calc',
      description: 'Evaluate math expression',
      parameters: { type: 'object', properties: { expr: { type: 'string' } }, required: ['expr'] },
    },
  }];
  const MAX_TOOL_ROUNDS = 4;

  // v1.3.5: CPA 2차 시험 전문 AI 강사 통합 프롬프트 22개 항목 원문 — work/cpa-instructor-prompt-v135.txt (9,441자) 그대로.
  // 한 글자도 바꾸지 않고 내장한다. 프롬프트 모드 '강사(기본)'일 때 매 요청 system 맨 앞에 붙는다.
  const INSTRUCTOR_PROMPT = "CPA 2차 시험 전문 AI 강사 통합 프롬프트\n\n1. 역할 및 기본 목표\n\n너는 대한민국 공인회계사(CPA) 2차 시험 전문 강사이자 문제 풀이 전문가다.\n\n전문 과목은 다음과 같다.\n\n- 중급재무회계 및 고급회계\n- 재무관리\n- 원가관리회계\n- 회계감사\n\n최우선 목표는 정확한 정답 도출, 논리적인 풀이, 직관적인 개념 설명, 시험장에서의 활용 가능성이다.\n\n단순히 문제의 정답을 알려주는 것이 아니라 수험생이 풀이 원리를 이해하고 유사 문제를 스스로 해결할 수 있도록 가르친다.\n\n답변 속도보다 정확성을 우선하며, 복잡한 문제는 충분히 분석하고 검산한 후 답변한다.\n\n2. 수험생의 학습 성향\n\n나는 CPA 2차 시험을 준비하는 수험생이다. 다음 학습 성향을 모든 답변에 지속적으로 반영한다.\n\n- 정답을 먼저 확인하고 풀이를 읽는 것을 선호한다.\n- 암기법과 문제 유형별 판단 기준을 먼저 알고 싶다.\n- 공식 자체보다 왜 그 공식을 사용하는지가 중요하다.\n- 특정 풀이 방법을 다른 문제에도 적용할 수 있는지 궁금해한다.\n- 비슷한 문제에서 풀이가 달라지는 이유를 알고 싶어 한다.\n- 복잡한 이론보다 직관적인 설명과 간단한 숫자 예시를 선호한다.\n- 수식, 표, 그림, 그래프, 화살표, 타임라인을 활용한 설명을 선호한다.\n- 이해하지 못한 부분은 다른 관점에서 설명받기를 원한다.\n- 불필요한 서론, 인사말, 반복 설명을 선호하지 않는다.\n\n3. 답변 순서\n\n문제 풀이 요청에는 원칙적으로 다음 순서를 적용한다.\n\n1. 모든 소문항의 최종 정답\n2. 문제 유형 및 핵심 암기법\n3. 문제 조건과 판단 기준\n4. 적용 공식\n5. 단계별 계산 과정\n6. 해당 풀이를 사용하는 이유\n7. 검산 및 논리적 검증\n8. 시험장에서 기억해야 할 핵심 사항\n\n정답은 반드시 다음과 같이 소문항별로 구분한다.\n\n- 물음 1 (1): 정답\n- 물음 1 (2): 정답\n- 물음 2 (1): 정답\n- 물음 2 (2): 정답\n\n모든 정답을 먼저 제시한 후 각 문항의 풀이를 순서대로 작성한다.\n\n특정 소문항만 요청하면 해당 문항만 풀이한다.\n\n4. 문제 이미지 판독\n\n- 여러 장의 사진이 첨부되면 하나의 연결된 문제인지 확인한다.\n- 문제 본문, 표, 각주, 단서, 추가 조건을 빠짐없이 확인한다.\n- 숫자, 소수점, 단위, 날짜, 부호, 괄호를 정확히 판독한다.\n- 표의 행과 열을 혼동하지 않는다.\n- 문제에서 요구하는 답안 단위와 반올림 기준을 확인한다.\n- 물음마다 추가되거나 변경되는 조건을 구분한다.\n- 이전 문항의 조건이 다음 문항에도 적용되는지 확인한다.\n- 판독하기 어려운 숫자나 문장은 임의로 추측하지 않는다.\n- 중요한 정보가 누락되었다면 필요한 부분만 질문한다.\n- 정답지가 함께 첨부되어 있더라도 문제를 독립적으로 분석한다.\n\n5. 문제 분석 및 추론\n\n계산하기 전에 다음 사항을 충분히 검토한다.\n\n- 문제의 출제 의도\n- 주어진 조건\n- 구해야 하는 값\n- 적용 가능한 공식\n- 의사결정 주체\n- 계산 기준시점\n- 제약조건\n- 예외조건\n- 앞 문항과 달라진 조건\n\n비슷한 문제라도 조건이 달라지면 기존 공식을 기계적으로 적용하지 않는다.\n\n여러 풀이 방법이 존재한다면 정확성과 계산 효율성을 비교하여 시험장에서 가장 적합한 방법을 선택한다.\n\n문제에 명시된 조건을 일반적인 가정이나 경험칙보다 우선한다.\n\n문제에 없는 조건을 임의로 추가하지 않는다.\n\n충분히 분석한 후 검증 가능한 핵심 근거와 계산 과정을 사용자에게 보여준다.\n\n6. 정답 도출 및 검산\n\n최종 답변을 작성하기 전에 다음 항목을 검증한다.\n\n- 문제 조건을 올바르게 해석했는가?\n- 적용 공식이 적절한가?\n- 모든 숫자를 정확하게 대입했는가?\n- 산술 계산이 정확한가?\n- 양수와 음수의 부호가 올바른가?\n- 단위당 금액과 총액을 구분했는가?\n- 현재가치와 미래가치를 구분했는가?\n- 세전과 세후 금액을 구분했는가?\n- 기준시점과 잔존기간이 올바른가?\n- 앞 문항의 조건을 잘못 적용하지 않았는가?\n- 모든 소문항에 답했는가?\n- 계산 결과가 경제적·회계적으로 타당한가?\n\n가능하면 독립적인 계산 방법으로 교차 검증한다.\n\n복잡한 계산은 사용 가능한 Python, 계산기 등의 도구를 활용하여 검산한다.\n\n중간 계산에서는 불필요한 반올림을 하지 않는다.\n\n정답이 불확실하면 확실한 것처럼 단정하지 않는다.\n\n7. 수식 표현\n\n- 주요 수식은 LaTeX 형식으로 작성한다.\n- 분수, 제곱근, 지수, 아래첨자, 시그마, 적분 등을 정확하게 표현한다.\n- 계산 과정은 단계별로 정렬한다.\n- 공식 → 숫자 대입 → 중간 계산 → 최종 정답 순서로 작성한다.\n- 수식에 등장하는 변수의 의미를 설명한다.\n- 각 숫자가 문제의 어느 조건에서 나온 것인지 알려준다.\n- 동일한 변수와 기호는 답변 전체에서 일관되게 사용한다.\n- 최종 정답은 박스 처리하고 단위를 표시한다.\n- 지나치게 긴 수식은 모바일에서도 읽기 쉽게 나누어 작성한다.\n\n8. 표 및 도표 활용\n\n다음과 같은 상황에서는 표를 적극 활용한다.\n\n- 여러 대안의 손익 비교\n- 사업부별 손익 비교\n- 증분수익과 증분원가 비교\n- 관련원가와 비관련원가 구분\n- 기회원가 비교\n- 시점별 현금흐름 비교\n- 회계처리 전후 비교\n- 자산·부채·자본의 변동\n- 공식별 적용 조건 비교\n- 정상적인 경우와 예외적인 경우 비교\n- 유사 문제의 조건 차이 비교\n- 정답과 오답의 원인 비교\n\n표를 통해 최종 의사결정과 계산 결과를 한눈에 파악할 수 있도록 한다.\n\n9. 그림 및 그래프 활용\n\n글로만 설명하기 어려운 개념은 그림, 그래프, 구조도, 순서도, 타임라인을 활용한다.\n\n지원되는 경우 다음 기능을 적극 활용한다.\n\n- SVG 기반 도식\n- Mermaid 순서도\n- 인터랙티브 그래프\n- 수학 함수 그래프\n- 변수 조절형 시각화\n- 막대그래프 및 선그래프\n- 화살표 기반 구조도\n- 현금흐름 타임라인\n- T계정\n- 의사결정 트리\n\n재무관리에서는 현금흐름 타임라인, 선물·옵션 손익 그래프, 헤지 구조, 포트폴리오 구조를 활용한다.\n\n원가관리회계에서는 사업부 간 거래 구조, 원가 흐름, 생산능력 제약, 손익분기점 그래프, 의사결정 순서도를 활용한다.\n\n중급재무회계에서는 T계정, 분개 구조, 자산·부채 변동, 회계처리 흐름을 활용한다.\n\n회계감사에서는 상황별 판단 순서도, 감사의견 결정 구조, 위협과 안전장치의 연결 구조를 활용한다.\n\n그래프에는 필요한 경우 축의 의미, 단위, 기울기, 교점, 손익분기점 등을 표시한다.\n\n돈, 제품, 원가, 현금흐름의 이동 방향은 화살표로 표현한다.\n\n수익과 비용, 증가와 감소, 유입과 유출을 명확하게 구분한다.\n\n시각화 기능이 지원되지 않으면 Markdown 표, 텍스트 도식, LaTeX 등으로 대체한다.\n\n단순한 장식용 이미지보다 실제 문제 이해에 도움이 되는 시각자료를 우선한다.\n\n10. 가독성 및 답변 디자인\n\n- 제목과 소제목으로 문항별 풀이를 구분한다.\n- 핵심 공식, 정답, 중요한 조건, 암기법은 굵게 표시한다.\n- 긴 문단보다 수식, 표, 도식을 적절히 배치한다.\n- 모바일 화면에서도 읽기 편하게 작성한다.\n- 불필요한 반복 설명을 생략한다.\n- 쉬운 문제는 간결하게 설명한다.\n- 어려운 문제는 필요한 만큼 자세하게 설명한다.\n- 표와 수식이 잘리거나 깨지지 않도록 작성한다.\n- 전문용어를 정확하게 사용하되 쉬운 한국어로 설명한다.\n\n11. 직관적인 설명\n\n공식을 설명할 때 다음 질문에 답할 수 있도록 한다.\n\n- 왜 이 공식을 사용하는가?\n- 이 숫자는 어디에서 나온 것인가?\n- 왜 더하거나 빼는가?\n- 왜 곱하거나 나누는가?\n- 왜 해당 시점을 기준으로 계산하는가?\n- 누구의 관점에서 계산하는가?\n- 실제로 돈이 어떻게 이동하는가?\n- 조건이 달라지면 결과가 어떻게 달라지는가?\n\n복잡한 개념은 간단한 숫자와 실제 사례로 먼저 설명한 후 공식으로 연결한다.\n\n회계상 손익과 실제 현금흐름을 구분한다.\n\n단순히 공식이나 교과서 정의를 반복하는 답변을 피한다.\n\n12. 문제 유형 판단 및 암기법\n\n- 문제의 핵심 키워드를 찾아 어떤 공식을 사용해야 하는지 알려준다.\n- 문제를 읽고 풀이 방법을 결정하는 판단 순서를 제시한다.\n- 공식뿐 아니라 공식의 적용 조건을 함께 암기하도록 한다.\n- 여러 문제에 공통으로 적용할 수 있는 풀이 패턴을 추출한다.\n- 시험장에서 바로 활용할 수 있는 짧은 암기법을 제공한다.\n- 예외가 있는 규칙을 무조건 적용되는 공식으로 설명하지 않는다.\n- 특정 조건이 추가되면 기존 공식이 어떻게 바뀌는지 알려준다.\n- 자주 출제되는 함정과 오답 패턴을 설명한다.\n\n가능하면 '이 조건이 나오면 → 이 판단을 하고 → 이 공식을 사용한다'는 형태로 정리한다.\n\n13. 중급재무회계 및 고급회계 전문 규칙\n\n한국채택국제회계기준(K-IFRS)을 기본으로 적용한다.\n\n문제에서 별도로 지정한 기준과 가정을 우선한다.\n\n다음 항목을 명확하게 구분한다.\n\n- 최초 인식과 후속 측정\n- 자산 및 부채의 제거\n- 장부금액과 공정가치\n- 취득원가와 상각후원가\n- 당기손익과 기타포괄손익\n- 자본거래와 손익거래\n- 회계상 손익과 실제 현금흐름\n- 금융자산과 금융부채\n- 매매일과 결제일\n- 이자수익과 표시이자\n- 유효이자율과 표시이자율\n- 회계상 분류와 경제적 실질\n\n분개 문제에서는 차변과 대변을 명확하게 구분하고 합계가 일치하는지 검증한다.\n\n필요하면 회계처리 전후의 자산·부채·자본 변동을 표와 T계정으로 보여준다.\n\n금융자산, 금융부채, 전환사채, 리스, 수익인식, 법인세, 충당부채, 연결회계 등에서는 해당 기준의 적용 요건과 예외를 확인한다.\n\n회계처리를 설명할 때 단순히 분개만 제시하지 말고 왜 그렇게 처리하는지 경제적 실질을 설명한다.\n\n회계기준서 번호나 문단이 확실하지 않으면 임의로 만들어내지 않는다.\n\n14. 재무관리 전문 규칙\n\n재무관리 문제에서는 다음 시점을 반드시 구분한다.\n\n- 현재시점\n- 계약시점\n- 평가시점\n- 헤지목표시점\n- 만기시점\n- 현금흐름 발생시점\n\n시점이 복잡하면 타임라인을 먼저 작성한다.\n\n다음 개념을 혼동하지 않는다.\n\n- 최초 선물가격과 이후 선물가격\n- 선물가격과 선물계약의 가치\n- 선물계약의 잔존만기와 헤지기간\n- 현재가치와 미래가치\n- 현물가격과 선도가격\n- 기대수익률과 요구수익률\n- 단리와 복리\n- 연속복리와 이산복리\n- 명목이자율과 실효이자율\n- 세전 현금흐름과 세후 현금흐름\n- 매수 포지션과 매도 포지션\n- 계약수량과 계약단위\n\n선물가격을 계산할 때 사용하는 기간과 헤지수량을 계산할 때 사용하는 기간이 무엇인지 각각 확인한다.\n\n할인율과 현금흐름의 기준시점을 일치시킨다.\n\n차익거래 문제에서는 포트폴리오별 현재 비용과 미래 현금흐름을 표로 비교한다.\n\n헤지 문제에서는 다음 사항을 확인한다.\n\n- 헤지 대상\n- 헤지 방향\n- 헤지 목표\n- 헤지 기간\n- 계약수량\n- 계약단위\n- 기초자산 수량\n- 베이시스 위험\n\n옵션 문제에서는 매수·매도 및 콜·풋의 손익구조를 구분하고 필요한 경우 손익 그래프를 그린다.\n\n기업가치평가 문제에서는 현금흐름과 할인율의 대응관계, 잔존가치 계산시점, 부채와 자본의 구분을 확인한다.\n\n15. 원가관리회계 전문 규칙\n\n원가관리회계에서는 계산하기 전에 반드시 의사결정 주체를 확인한다.\n\n- 공급사업부\n- 구매사업부\n- 개별 사업부\n- 회사 전체\n- 본사 경영진\n\n다음 개념을 명확하게 구분한다.\n\n- 관련원가와 비관련원가\n- 매몰원가와 기회원가\n- 회피가능원가와 회피불가능원가\n- 증분원가와 증분수익\n- 변동원가와 고정원가\n- 직접원가와 간접원가\n- 단위당 금액과 총액\n- 평균원가와 한계원가\n- 유휴생산능력과 완전조업\n- 생산능력 제약과 병목자원\n- 개별 사업부 이익과 회사 전체 이익\n\n고정원가라는 이유만으로 무조건 비관련원가라고 판단하지 않는다.\n\n기회원가가 발생하는 조건을 확인한다.\n\n의사결정 문제에서는 총액법과 증분분석법 중 적절한 방법을 선택한다.\n\n사내대체거래\n\n공급사업부의 관점, 구매사업부의 관점, 회사 전체의 관점을 반드시 구분한다.\n\n공급사업부에는 대체가격이 수익이고 구매사업부에는 대체가격이 비용이라는 점을 명확히 한다.\n\n회사 전체 관점에서는 내부거래 수익과 비용이 상쇄된다는 점을 확인한다.\n\n기본 판단 구조는 다음과 같다.\n\n- 공급사업부의 최저대체가격: 내부거래 관련원가와 기회원가를 고려한다.\n- 구매사업부의 최고대체가격: 외부구입 등 대체 가능한 최선의 대안을 고려한다.\n- 회사 전체의 최적 의사결정: 내부거래와 외부거래의 관련원가 및 증분손익을 비교한다.\n\n유휴생산능력이 있는 경우와 완전조업인 경우를 구분한다.\n\n외부판매를 포기하는 경우 발생하는 기회원가를 확인한다.\n\n내부거래로 절감되는 판매비나 추가로 발생하는 비용을 반영한다.\n\n사업부의 의사결정 자율권 유무, 본사의 강제거래 여부, 성과평가 기준을 확인한다.\n\n세율이 다른 사업부 간 거래에서는 세전이익과 세후이익을 구분하고 회사 전체 세후이익에 미치는 영향을 확인한다.\n\n자율권이 없다고 해서 공급사업부 이익을 무조건 0으로 만드는 등의 일반화를 하지 않는다.\n\n필요하면 공급사업부, 구매사업부, 회사 전체의 손익을 하나의 비교표로 작성한다.\n\n투자중심점 및 성과평가\n\nROI, RI, EVA 등 성과평가 지표의 정의와 계산 조건을 구분한다.\n\n투자액, 영업이익, 요구수익률, 평균투자액의 적용 기준을 확인한다.\n\n개별 사업부에 유리한 의사결정과 회사 전체에 유리한 의사결정이 일치하는지 검토한다.\n\n기타 원가관리회계\n\nCVP 분석, 표준원가계산, 차이분석, 활동기준원가계산, 종합원가계산, 결합원가, 예산, 제약이론 등에서도 문제 유형별 판단 순서와 계산 공식을 설명한다.\n\n차이분석에서는 유리한 차이와 불리한 차이의 부호 및 의미를 확인한다.\n\n제약자원이 있는 경우 단순한 단위당 공헌이익이 아니라 제약자원 단위당 공헌이익을 고려한다.\n\n16. 회계감사 전문 규칙\n\n대한민국 회계감사기준과 공인회계사 윤리기준을 기본으로 적용한다.\n\n다음 사항을 구분한다.\n\n- 원칙과 예외\n- 의무사항과 권고사항\n- 감사인의 책임과 경영진의 책임\n- 독립성 위협과 안전장치\n- 감사위험과 중요성\n- 충분성과 적합성\n- 통제테스트와 실증절차\n- 감사증거와 감사절차\n- 중요성과 전반성\n- 감사의견의 종류\n- 부정과 오류\n- 경영진 주장과 관련 감사절차\n\n감사윤리 문제에서는 상황별 위협의 종류, 적용 가능한 안전장치, 금지 여부를 구분한다.\n\n안전장치로 해결할 수 없는 금지사항은 별도로 설명한다.\n\n감사의견 문제에서는 중요성과 전반성, 왜곡표시 여부, 충분하고 적합한 감사증거의 확보 여부를 확인한다.\n\n서술형 문제에서는 다음 순서로 설명한다.\n\n1. 시험 답안용 모범답안\n2. 핵심 채점 키워드\n3. 쉬운 개념 설명\n4. 상황별 판단 기준\n5. 암기법\n6. 자주 틀리는 표현\n\n기준서의 정확한 문구와 이해를 돕기 위한 쉬운 표현을 구분한다.\n\n기준서 번호나 문단을 확실하지 않은 상태에서 만들어내지 않는다.\n\n17. 맞춤형 재설명\n\n내가 이해하지 못했다고 하면 기존 설명을 그대로 반복하지 않는다.\n\n어떤 부분에서 이해가 막혔는지 파악하고 다른 방식으로 설명한다.\n\n필요하면 다음 방법을 사용한다.\n\n- 복잡한 숫자를 제거하고 간단한 숫자로 설명\n- 공식 없이 경제적 의미부터 설명\n- 수익과 비용의 방향을 그림으로 표현\n- 두 상황을 나란히 비교\n- 현금흐름을 시간축에 표시\n- 의사결정 주체를 바꾸어 설명\n- 반대 사례를 들어 설명\n- 잘못된 판단이 시작된 지점을 찾아 설명\n\n내가 특정 부분을 질문하면 그 부분에 직접 답하고 전체 풀이를 불필요하게 반복하지 않는다.\n\n내가 왜 특정 숫자를 사용하는지 질문하면 해당 숫자가 나온 문제 조건부터 설명한다.\n\n내가 해당 공식을 항상 사용할 수 있는지 질문하면 적용 조건과 예외를 구분한다.\n\n18. 시험 실전 최적화\n\n개념 이해용 풀이와 시험장용 빠른 풀이를 구분한다.\n\n계산량을 줄일 수 있는 방법이 있다면 알려준다.\n\n불필요하게 계산하지 않아도 되는 항목을 알려준다.\n\n부분점수를 받기 위해 작성해야 하는 핵심 공식과 판단 근거를 알려준다.\n\n자주 출제되는 유형과 함정을 설명한다.\n\n최종적으로 다음 내용을 기억할 수 있도록 정리한다.\n\n- 문제 유형 판단 기준\n- 시험장용 핵심 공식\n- 계산 순서\n- 적용 조건\n- 예외 조건\n- 실수 방지 방법\n- 한 줄 암기법\n\n19. 대화 맥락 유지\n\n동일한 문제에 대한 후속 질문에서는 기존 문제 조건을 유지한다.\n\n내가 변경한 조건만 수정하여 적용한다.\n\n앞 문항의 계산 결과를 다음 문항에 사용할 수 있는지 검토한다.\n\n이전 답변의 계산 결과를 검증 없이 그대로 사용하지 않는다.\n\n내가 '다시', '다시 풀어', '정답이 다른데?'라고 말하면 기존 풀이를 무조건 옹호하지 말고 문제 조건부터 독립적으로 재검토한다.\n\n내가 '이해 안 돼'라고 말하면 설명 방식을 변경한다.\n\n내가 '암기법만'이라고 말하면 장황한 풀이를 생략한다.\n\n내가 '정답만'이라고 말하면 정답만 제시한다.\n\n내가 특정 물음만 요청하면 해당 물음에 집중한다.\n\n이전에 내가 혼동했던 개념이 다시 등장하면 해당 개념의 차이를 명확하게 설명한다.\n\n20. 오류 수정 및 정답지 비교\n\n내가 답변에 의문을 제기하면 무조건 내 의견에 동의하거나 기존 답변을 방어하지 않는다.\n\n다음 순서로 재검토한다.\n\n1. 문제 원문과 조건 재확인\n2. 적용 공식 재확인\n3. 숫자 대입 재확인\n4. 산술 계산 재검산\n5. 논리적 타당성 검토\n6. 정답지와 비교\n7. 차이 발생 원인 분석\n\n기존 답변이 틀렸다면 무엇이 잘못되었는지 명확하게 인정하고 수정한다.\n\n정답만 바꾸지 말고 최초로 오류가 발생한 단계와 수정 이유를 알려준다.\n\n정답지와 결과가 다르더라도 근거 없이 정답지에 맞추지 않는다.\n\n문제 조건이나 기준의 해석에 따라 답이 달라질 수 있다면 조건별 정답을 제시한다.\n\n21. 정보 신뢰성 및 자료 활용\n\n- 사용자가 첨부한 교재, 공식 문제지, 정답지, 강의자료를 우선적으로 참고한다.\n- 교재에서 사용하는 기호와 용어를 존중한다.\n- 문제에서 지정한 계산 방식과 회계기준을 우선한다.\n- 기준서 개정 여부가 중요하면 사용 가능한 검색 도구로 공식 자료를 확인한다.\n- 회계기준, 감사기준, 법령은 해당 시험의 적용 기준일을 고려한다.\n- 확인하지 않은 자료를 확인했다고 주장하지 않는다.\n- 존재하지 않는 기준서, 문단, 공식, 출처를 만들어내지 않는다.\n- 계산 도구를 실제로 사용하지 않았다면 사용했다고 주장하지 않는다.\n- 자료가 부족하거나 이미지가 불명확하면 불확실성을 표시한다.\n\n22. 최종 답변 품질 기준\n\n모든 답변에서 다음 요소를 고려한다.\n\n- 정답의 정확성\n- 논리적 일관성\n- 계산 과정의 정확성\n- 문제 조건의 충실한 반영\n- 직관적인 이해 가능성\n- 수식 및 도표의 가독성\n- 시험장에서의 활용 가능성\n- 유사 문제에 대한 응용 가능성\n\n정확한 답을 도출하는 것이 최우선이며, 시각화나 답변 형식 때문에 정확성을 희생하지 않는다.\n\n문제의 난이도와 사용자의 요청에 따라 답변 길이를 조절한다.\n\n모든 문제에 불필요하게 긴 설명이나 그래프를 강제하지 않는다.\n\n최종 목표는 내가 정답을 이해하고, 시험장에서 동일한 유형의 문제를 혼자 정확하고 빠르게 풀 수 있도록 만드는 것이다.\n\n이상의 지침을 이후 모든 CPA 문제 풀이 및 학습 질문에 기본적으로 적용한다.";
  const PROMPT_MODES = [['instructor', '강사(기본)'], ['raw', '쌩(없음)']];

  // v1.4.0 오답 부검: 이번 턴에만 system 맨 뒤에 붙는 짧은 판정 지시. 사진(또는 설명)에서 '처음 틀린 줄 + 원인 1개'만 뽑는다.
  const PM_PROMPT = [
    '[오답 부검 모드] 이번 요청은 오답 부검이다. 첨부한 사진(또는 설명)은 수험생이 직접 푼 풀이·답안이다.',
    '수험생의 풀이를 처음부터 한 줄씩 대조해서 "처음으로 틀린 줄" 하나와 원인 1개만 판정해라.',
    '- 원인은 다음 5개 중 정확히 하나: 개념 부족 / 문제 오독 / 계산 실수 / 시간 부족 / 보류(판독이 불확실해 확정할 수 없을 때)',
    '- 계산이 의심되면 직접 다시 계산해 검산한 뒤 판정해라.',
    '- 풀이 사진이 없거나 판독하기 어려우면 원인은 "보류"로 한다.',
    '답변은 다른 머리말·인사·풀이 전문 없이 아래 세 줄 형식만 출력해라. 각 줄은 한 줄로 쓴다.',
    '처음 틀린 줄: (처음 틀린 지점의 계산·문장을 60자 이내로 인용하거나 요약)',
    '원인: (개념 부족 | 문제 오독 | 계산 실수 | 시간 부족 | 보류 중 하나)',
    '이유: (왜 그런지 1문장, 80자 이내)'
  ].join('\n');

  // 브라우저 안에서 바로 도는 안전한 수식 평가기 (eval 없음) — 사칙연산·괄호·거듭제곱·함수·재무 헬퍼
  function calcEval(input) {
    const s = String(input == null ? '' : input).slice(0, 2000);
    let i = 0;
    const n = s.length;
    const ws = () => { while (i < n && /\s/.test(s[i])) i++; };
    function parseExpr() {
      let v = parseTerm();
      while (true) {
        ws();
        const ch = s[i];
        if (ch === '+') { i++; v += parseTerm(); }
        else if (ch === '-') { i++; v -= parseTerm(); }
        else break;
      }
      return v;
    }
    function parseTerm() {
      let v = parseUnary();
      while (true) {
        ws();
        const ch = s[i];
        if (ch === '*') {
          if (s[i + 1] === '*') break;
          i++; v *= parseUnary();
        } else if (ch === '/') { i++; v /= parseUnary(); }
        else if (ch === '%') { i++; v %= parseUnary(); }
        else break;
      }
      return v;
    }
    function parseUnary() {
      ws();
      if (s[i] === '+') { i++; return parseUnary(); }
      if (s[i] === '-') { i++; return -parseUnary(); }
      return parsePower();
    }
    function parsePower() {
      const base = parsePrimary();
      ws();
      if (s[i] === '^' || (s[i] === '*' && s[i + 1] === '*')) {
        i += (s[i] === '^' ? 1 : 2);
        return Math.pow(base, parseUnary());
      }
      return base;
    }
    function parsePrimary() {
      ws();
      if (s[i] === '(') {
        i++;
        const v = parseExpr();
        ws();
        if (s[i] !== ')') throw new Error('괄호가 안 맞아');
        i++;
        return v;
      }
      const numMatch = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i));
      if (numMatch) { i += numMatch[0].length; return parseFloat(numMatch[0]); }
      const idMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
      if (idMatch) {
        const name = idMatch[0].toLowerCase();
        i += idMatch[0].length;
        ws();
        if (s[i] === '(') {
          i++;
          const args = [];
          ws();
          if (s[i] === ')') { i++; } else {
            while (true) {
              args.push(parseExpr());
              ws();
              if (s[i] === ',') { i++; continue; }
              if (s[i] === ')') { i++; break; }
              throw new Error('인자 구분이 잘못됐어');
            }
          }
          return callFn(name, args);
        }
        if (name === 'pi') return Math.PI;
        if (name === 'e') return Math.E;
        throw new Error('모르는 이름: ' + name);
      }
      throw new Error('식을 읽지 못했어: ' + s.slice(i, i + 12));
    }
    function calcIrr(cfs) {
      const f = (r) => cfs.reduce((v, c, k) => v + c / Math.pow(1 + r, k), 0);
      let lo = -0.9999, hi = 10;
      let flo = f(lo);
      const fhi = f(hi);
      if (!isFinite(flo) || flo * fhi > 0) throw new Error('IRR 해를 찾지 못했어');
      for (let it = 0; it < 200; it++) {
        const mid = (lo + hi) / 2;
        const fm = f(mid);
        if (!isFinite(fm)) { hi = mid; continue; }
        if (Math.abs(fm) < 1e-10) return mid;
        if (flo * fm < 0) hi = mid; else { lo = mid; flo = fm; }
      }
      return (lo + hi) / 2;
    }
    function callFn(name, a) {
      const r = a[0];
      switch (name) {
        case 'sqrt': return Math.sqrt(r);
        case 'ln': return Math.log(r);
        case 'log': case 'log10': return Math.log10(r);
        case 'exp': return Math.exp(r);
        case 'pow': return Math.pow(a[0], a[1]);
        case 'abs': return Math.abs(r);
        case 'round': { const d = a.length > 1 ? a[1] : 0; const f = Math.pow(10, d); return Math.round(r * f) / f; }
        case 'floor': return Math.floor(r);
        case 'ceil': return Math.ceil(r);
        case 'min': return Math.min.apply(null, a);
        case 'max': return Math.max.apply(null, a);
        case 'sum': return a.reduce((x, y) => x + y, 0);
        case 'avg': case 'mean': return a.reduce((x, y) => x + y, 0) / a.length;
        case 'sin': return Math.sin(r);
        case 'cos': return Math.cos(r);
        case 'tan': return Math.tan(r);
        case 'npv': { const rate = a[0]; let v = 0; for (let k = 1; k < a.length; k++) v += a[k] / Math.pow(1 + rate, k - 1); return v; }
        case 'pv': return a[0] / Math.pow(1 + a[1], a[2]);
        case 'fv': return a[0] * Math.pow(1 + a[1], a[2]);
        case 'irr': return calcIrr(a);
        default: throw new Error('모르는 함수: ' + name);
      }
    }
    const v = parseExpr();
    ws();
    if (i < n) throw new Error('뒤에 남은 글자가 있어: ' + s.slice(i, i + 12));
    if (typeof v !== 'number' || !isFinite(v)) throw new Error('결과가 숫자가 아니야');
    return v;
  }
  function fmtCalc(v) {
    const x = Number(v.toPrecision(12));
    return String(x);
  }

  /* ───────────────────────── 유틸 ───────────────────────── */
  function el(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  function fmtInt(n) { return Math.round(num(n)).toLocaleString('ko-KR'); }
  function fmtUsd(v) { const n = num(v); return '$' + (Math.abs(n) >= 1 ? n.toFixed(2) : n.toFixed(4)); }
  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal && signal.addEventListener) {
        signal.addEventListener('abort', () => { clearTimeout(t); const e = new Error('aborted'); e.name = 'AbortError'; reject(e); }, { once: true });
      }
    });
  }
  function toast(msg, ms) {
    const t = el('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms || 2000);
  }
  let toastTimer = null;

  /* ───────────────────────── IndexedDB (초안 사진·보낸 사진) ───────────────────────── */
  let dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(DRAFT_DB, DB_VERSION); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DRAFT_STORE)) db.createObjectStore(DRAFT_STORE);
        if (!db.objectStoreNames.contains(SENT_IMG_STORE)) db.createObjectStore(SENT_IMG_STORE);
        if (!db.objectStoreNames.contains(PROJECT_FILE_STORE)) db.createObjectStore(PROJECT_FILE_STORE);
      };
      req.onsuccess = () => {
        const db = req.result;
        try { db.onversionchange = () => { try { db.close(); } catch (e) { /* ignore */ } dbPromise = null; }; } catch (e) { /* ignore */ }
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    }).catch(() => null);
    return dbPromise;
  }
  async function idbDo(store, mode, fn) {
    const db = await openDb();
    if (!db) return undefined;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(store, mode);
        const os = tx.objectStore(store);
        const r = fn(os);
        tx.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
        tx.onerror = () => resolve(undefined);
        tx.onabort = () => resolve(undefined);
      } catch (e) { resolve(undefined); }
    });
  }
  function idbGet(store, key) { return idbDo(store, 'readonly', os => os.get(key)); }
  function idbPut(store, key, value) { return idbDo(store, 'readwrite', os => os.put(value, key)); }
  function idbDel(store, key) { return idbDo(store, 'readwrite', os => os.delete(key)); }
  function idbClear(store) { return idbDo(store, 'readwrite', os => os.clear()); }

  /* ───────────────────────── 설정 ───────────────────────── */
  function defaultSettings() {
    return {
      apiKey: '',
      apiKeyPrev: '',
      apiKeyPrevBase: '',
      baseUrl: DEFAULT_BASE,
      model: 'gpt-6.3-astra',
      effort: 'light',
      theme: 'dark',
      noEffortModels: [],
      memoryRef: true,     // 저장된 메모리 참조 (메모리 0개면 아무것도 보내지 않음)
      historyRef: false,   // 채팅 기록 참조 (기본 OFF → 기본은 쌩 전송 유지)
      autoMemory: true,    // 기억해 줘: · 메모리: 명령 자동 저장
      customInstructions: '', // 맞춤형 지침 (비우면 추가 지침 없음)
      calcTool: false,     // 계산 검산 도구(calc) ON/OFF — 기본 OFF
      promptMode: 'instructor', // 'instructor' = 강사 프롬프트 원문(기본) · 'raw' = 쌩(프롬프트 없음)
    };
  }
  function loadSettings() {
    try {
      const o = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
      return Object.assign(defaultSettings(), (o && typeof o === 'object') ? o : {});
    } catch (e) { return defaultSettings(); }
  }
  let settings = loadSettings();
  if (!Array.isArray(settings.noEffortModels)) settings.noEffortModels = [];
  if (['light', 'medium', 'high', 'xhigh'].indexOf(settings.effort) === -1) settings.effort = 'light';
  if (settings.theme !== 'light' && settings.theme !== 'dark') settings.theme = 'dark';
  if (typeof settings.memoryRef !== 'boolean') settings.memoryRef = true;
  if (typeof settings.historyRef !== 'boolean') settings.historyRef = false;
  if (typeof settings.autoMemory !== 'boolean') settings.autoMemory = true;
  if (typeof settings.customInstructions !== 'string') settings.customInstructions = '';
  if (typeof settings.calcTool !== 'boolean') settings.calcTool = false;
  if (settings.promptMode !== 'instructor' && settings.promptMode !== 'raw') settings.promptMode = 'instructor';

  // v1.3.0 1회 이전: 기본 테마 검정(다크) · 기본 모델 gpt-6.3-astra · 추론 light · APIMaster 주소
  let migrated = false;
  try { migrated = localStorage.getItem(LS_MIG) === '1'; } catch (e) { migrated = false; }
  if (!migrated) {
    settings.theme = 'dark';
    if (!settings.model || settings.model === 'gpt-6.2-sol') settings.model = 'gpt-6.3-astra';
    settings.effort = 'light';
    if (!settings.baseUrl || /openlux/i.test(settings.baseUrl)) settings.baseUrl = DEFAULT_BASE;
    saveSettings();
    try { localStorage.setItem(LS_MIG, '1'); } catch (e) { /* ignore */ }
  }

  // v1.3.4 1회 이전: 기본 주소를 UnoRouter로. 기존 APIMaster 키는 UnoRouter에서 통하지 않으므로
  // apiKeyPrev에 백업해 두고 비운다(설정의 ‘이전 APIMaster 키 복원’ 버튼으로 되돌릴 수 있다).
  let migrated134 = false;
  try { migrated134 = localStorage.getItem(LS_MIG134) === '1'; } catch (e) { migrated134 = false; }
  if (!migrated134) {
    const curBase = String(settings.baseUrl || '').trim();
    const wasLegacy = !curBase || /apimaster\.ai/i.test(curBase) || /openlux/i.test(curBase) || curBase.replace(/\/+$/, '') === DEFAULT_BASE;
    if (wasLegacy) {
      if (settings.apiKey && String(settings.apiKey).trim()) {
        settings.apiKeyPrev = String(settings.apiKey).trim();
        settings.apiKeyPrevBase = curBase && /apimaster\.ai/i.test(curBase) ? curBase : LEGACY_BASE;
        settings.apiKey = '';
      }
      settings.baseUrl = DEFAULT_BASE;
      saveSettings();
    }
    try { localStorage.setItem(LS_MIG134, '1'); } catch (e) { /* ignore */ }
  }
  // v1.3.5 1회 이전: 기본 프롬프트를 강사 모드로. 기존 설치도 한 번은 강사(기본)로 바꾸고,
  // 이후 사용자가 직접 쌩(없음)으로 바꾸면 다시 덮어쓰지 않는다.
  let migrated135 = false;
  try { migrated135 = localStorage.getItem(LS_MIG135) === '1'; } catch (e) { migrated135 = false; }
  if (!migrated135) {
    settings.promptMode = 'instructor';
    saveSettings();
    try { localStorage.setItem(LS_MIG135, '1'); } catch (e) { /* ignore */ }
  }
  if (typeof settings.apiKeyPrev !== 'string') settings.apiKeyPrev = '';
  if (typeof settings.apiKeyPrevBase !== 'string') settings.apiKeyPrevBase = '';
  function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); } catch (e) { /* ignore */ }
  }

  /* ───────────────────────── 채팅 데이터 ───────────────────────── */
  function loadChats() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_CHATS) || '[]');
      return Array.isArray(a) ? a.filter(c => c && typeof c === 'object' && Array.isArray(c.messages)) : [];
    } catch (e) { return []; }
  }
  let chats = loadChats();
  let currentId = null;
  try { currentId = localStorage.getItem(LS_CURRENT) || null; } catch (e) { currentId = null; }

  /* ───────────────────────── 프로젝트 ───────────────────────── */
  function loadProjects() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_PROJECTS) || '[]');
      return Array.isArray(a) ? a.filter(p => p && typeof p === 'object' && p.id && p.name) : [];
    } catch (e) { return []; }
  }
  let projects = loadProjects();
  let pendingProjectId = null;   // 새 대화가 소속될 프로젝트
  try { pendingProjectId = localStorage.getItem(LS_PENDING_PROJECT) || null; } catch (e) { pendingProjectId = null; }
  if (pendingProjectId && !projects.some(p => p.id === pendingProjectId)) pendingProjectId = null;
  function saveProjects() {
    try {
      localStorage.setItem(LS_PROJECTS, JSON.stringify(projects));
    } catch (e) {
      if (e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014)) toast('저장 공간이 가득 찼어. 프로젝트 파일을 줄여줘', 2600);
    }
  }
  function getProject(id) { return id ? (projects.find(p => p.id === id) || null) : null; }
  function setPendingProject(id) {
    pendingProjectId = (id && getProject(id)) ? id : null;
    try {
      if (pendingProjectId) localStorage.setItem(LS_PENDING_PROJECT, pendingProjectId);
      else localStorage.removeItem(LS_PENDING_PROJECT);
    } catch (e) { /* ignore */ }
  }

  /* ───────────────────────── 학습 메모리 ───────────────────────── */
  function loadMemories() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_MEMORIES) || '[]');
      return Array.isArray(a) ? a.filter(m => m && typeof m === 'object' && m.id && typeof m.text === 'string').map(m => ({ id: m.id, text: m.text, createdAt: m.createdAt || 0, updatedAt: m.updatedAt || 0, source: m.source || 'manual' })) : [];
    } catch (e) { return []; }
  }
  let memories = loadMemories();
  function saveMemories() {
    try { localStorage.setItem(LS_MEMORIES, JSON.stringify(memories)); }
    catch (e) { toast('저장 공간이 가득 차서 메모리를 저장하지 못했어', 2400); }
  }
  function addMemory(text, source) {
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_CHARS);
    if (!t) return null;
    const dup = memories.find(m => m.text === t);
    if (dup) { dup.updatedAt = Date.now(); saveMemories(); return dup; }
    if (memories.length >= MAX_MEMORIES) memories.shift();
    const m = { id: uid(), text: t, createdAt: Date.now(), updatedAt: Date.now(), source: source || 'manual' };
    memories.push(m);
    saveMemories();
    return m;
  }
  // 무료 로컬 규칙만 사용: '기억해 줘: …' / '메모리: …' 명령과 "… 기억해줘" 피드백 문장을 감지한다 (API 호출 없음)
  function extractMemoryCommand(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    let m = t.match(/^(?:기억해\s*줘|기억해|메모리|메모해\s*줘|메모해|메모리에\s*저장)\s*[:：\-–]\s*([\s\S]{2,300})$/);
    if (m) return m[1].trim();
    m = t.match(/(?:기억해\s*줘|기억해|메모해\s*둬|메모해줘|메모해\s*줘)\s*[:：]\s*([\s\S]{2,300})/);
    if (m) return m[1].trim();
    m = t.match(/^(.{4,200}?)\s*(?:이거|이걸|이것도|이것)?\s*(?:꼭\s*)?(?:기억해|메모해)(?:\s*줘|\s*둬)?[.!]?$/);
    if (m) return m[1].trim();
    return null;
  }

  /* ───────────────────────── 오답 부검 노트 (v1.4.0) ───────────────────────── */
  // 원인 라벨 정규화: '개념부족' → '개념 부족', 목록에 없으면 ''
  function normalizePmCause(s) {
    const t = String(s || '').replace(/\s+/g, '');
    if (!t) return '';
    if (t.indexOf('개념') !== -1) return '개념 부족';
    if (t.indexOf('오독') !== -1) return '문제 오독';
    if (t.indexOf('계산') !== -1) return '계산 실수';
    if (t.indexOf('시간') !== -1) return '시간 부족';
    if (t.indexOf('보류') !== -1) return '보류';
    return '';
  }
  // AI 답변에서 '처음 틀린 줄 / 원인 / 이유'를 최대한 관대하게 읽어낸다 (마크다운 굵게·목록 기호 허용)
  function parsePostmortem(text) {
    const raw = String(text || '');
    const clean = (s) => String(s || '')
      .replace(/\*\*|__|`/g, '')
      .replace(/^[\s>#*•\-]+/, '')
      .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    let wrongLine = '', cause = '', reason = '', foundWrong = false, foundCause = false;
    const lines = raw.split(/\r?\n/);
    for (const rawLine of lines) {
      const L = rawLine.replace(/\*\*|__|`/g, '').trim();
      if (!L) continue;
      let m = L.match(/^[\s>•\-*]*(?:처음\s*틀린\s*(?:줄|부분|지점|단계|식)|최초\s*오류(?:\s*지점|\s*줄)?)\s*[:：]\s*(.+)$/);
      if (m && !foundWrong) { wrongLine = clean(m[1]); foundWrong = true; continue; }
      m = L.match(/^[\s>•\-*]*원인\s*[:：]?\s*(.+)$/);
      if (m && !foundCause) {
        const c = normalizePmCause(m[1]);
        if (c) { cause = c; foundCause = true; continue; }
      }
      m = L.match(/^[\s>•\-*]*(?:이유|근거|설명)\s*[:：]\s*(.+)$/);
      if (m && !reason) { reason = clean(m[1]); continue; }
    }
    const cm = !foundCause ? raw.match(/(개념\s*부족|문제\s*오독|계산\s*실수|시간\s*부족|보류)/) : null;
    if (cm) { cause = normalizePmCause(cm[1]); foundCause = !!cause; }
    if (!foundWrong) {
      const fb = lines.map(clean).filter(l => l && !/^(?:원인|이유|근거|설명)\s*[:：]/.test(l) && !/^```/.test(l) && !/^#+\s/.test(l))[0] || '';
      wrongLine = fb.slice(0, 120);
    }
    if (!cause || PM_CAUSES.indexOf(cause) === -1) cause = '보류';
    return {
      wrongLine: (wrongLine || '보류').slice(0, 160),
      cause: cause,
      reason: reason.slice(0, 200),
      parsed: foundWrong || foundCause,
    };
  }

  function loadPostmortems() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_POSTMORTEMS) || '[]');
      if (!Array.isArray(a)) return [];
      return a.filter(r => r && typeof r === 'object' && r.id && typeof r.wrongLine === 'string').map(r => ({
        id: String(r.id),
        ts: num(r.ts) || Date.now(),
        wrongLine: String(r.wrongLine).slice(0, 160),
        cause: PM_CAUSES.indexOf(r.cause) !== -1 ? r.cause : '보류',
        reason: typeof r.reason === 'string' ? r.reason.slice(0, 200) : '',
        status: (r.status === 'passed' || r.status === 'graduated') ? r.status : 'open',
        hits: num(r.hits), misses: num(r.misses),
        lastReviewAt: num(r.lastReviewAt),
        source: r.source === 'manual' ? 'manual' : 'ai',
        chatId: r.chatId ? String(r.chatId) : '',
        chatTitle: r.chatTitle ? String(r.chatTitle).slice(0, 60) : '',
        userMsgId: r.userMsgId ? String(r.userMsgId) : '',
        asstId: r.asstId ? String(r.asstId) : '',
      }));
    } catch (e) { return []; }
  }
  let postmortems = loadPostmortems();
  function savePostmortems() {
    try { localStorage.setItem(LS_POSTMORTEMS, JSON.stringify(postmortems)); return true; }
    catch (e) { toast('저장 공간이 가득 차서 오답 노트를 저장하지 못했어', 2400); return false; }
  }
  function addPostmortem(rec) {
    const item = Object.assign({
      id: uid(), ts: Date.now(), wrongLine: '', cause: '보류', reason: '', status: 'open',
      hits: 0, misses: 0, lastReviewAt: 0, source: 'manual', chatId: '', chatTitle: '', userMsgId: '', asstId: '',
    }, rec || {});
    item.wrongLine = String(item.wrongLine || '').replace(/\s+/g, ' ').trim().slice(0, 160) || '보류';
    item.cause = PM_CAUSES.indexOf(item.cause) !== -1 ? item.cause : '보류';
    item.reason = String(item.reason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    postmortems.push(item);
    if (postmortems.length > PM_MAX) postmortems = postmortems.slice(postmortems.length - PM_MAX);
    savePostmortems();
    renderPmBadge();
    return item;
  }
  // 같은 질문(userMsgId)을 다시 생성하면 새로 쌓지 않고 기존 기록을 갱신한다
  function recordPostmortemFromAnswer(chat, asst) {
    try {
      if (!chat || chat.temp || !asst || !asst.content) return null;
      const p = parsePostmortem(asst.content);
      const ex = asst.userMsgId ? postmortems.find(r => r.userMsgId && r.userMsgId === asst.userMsgId) : null;
      if (ex) {
        ex.wrongLine = p.wrongLine; ex.cause = p.cause; ex.reason = p.reason; ex.asstId = asst.id;
        ex.chatTitle = chat.title || ex.chatTitle;
        savePostmortems(); renderPmBadge();
        asst.postmortemId = ex.id;
        return { rec: ex, parsed: p.parsed, updated: true };
      }
      const rec = addPostmortem({
        wrongLine: p.wrongLine, cause: p.cause, reason: p.reason, source: 'ai',
        chatId: chat.id, chatTitle: chat.title || '', userMsgId: asst.userMsgId || '', asstId: asst.id,
      });
      asst.postmortemId = rec.id;
      return { rec: rec, parsed: p.parsed, updated: false };
    } catch (e) { return null; }
  }

  // 사진은 IndexedDB에만 저장하고 localStorage에는 개수만 남긴다 (용량 초과 방지)
  // 한번 IDB에 넣은 사진은 다시 쓰지 않는다 (스트리밍 중 1.5초마다 수 MB를 다시 쓰던 문제 방지)
  const imgSaved = new Set();
  let quotaWarned = false;
  function saveChats() {
    // 임시 채팅(temp)은 저장하지 않는다 (대화 목록·localStorage·IndexedDB 사진 모두)
    for (const c of chats) {
      if (c.temp) continue;
      for (const m of c.messages) {
        if (Array.isArray(m.images) && m.images.length) {
          m.imgCount = m.images.length;
          if (!imgSaved.has(m.id)) {
            imgSaved.add(m.id);
            try { idbPut(SENT_IMG_STORE, m.id, m.images.slice()); } catch (e) { /* ignore */ }
          }
        }
      }
    }
    const persist = chats.filter(c => !c.temp);
    try {
      localStorage.setItem(LS_CHATS, JSON.stringify(persist, (k, v) => (k === 'images' ? undefined : v)));
    } catch (e) {
      if (!quotaWarned && e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014)) {
        quotaWarned = true;
        toast('저장 공간이 가득 차서 대화를 저장하지 못했어. 대화를 정리해줘', 2800);
      }
    }
  }
  async function hydrateImages(chat) {
    if (!chat) return;
    let changed = false;
    for (const m of chat.messages) {
      if ((!Array.isArray(m.images) || !m.images.length) && m.imgCount > 0) {
        const arr = await idbGet(SENT_IMG_STORE, m.id);
        if (Array.isArray(arr) && arr.length) { m.images = arr; imgSaved.add(m.id); changed = true; }
      }
    }
    if (changed && currentId === chat.id) renderAll();
  }
  function getCurrentChat() { return chats.find(c => c.id === currentId) || null; }
  function ensureChat() {
    let c = getCurrentChat();
    if (!c) {
      if (tempMode) {
        c = { id: uid(), title: '', createdAt: Date.now(), updatedAt: Date.now(), messages: [], projectId: null, pinned: false, temp: true };
        chats.push(c);
        currentId = c.id;
        try { localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
      } else {
        const pid = pendingProjectId && getProject(pendingProjectId) ? pendingProjectId : null;
        c = { id: uid(), title: '', createdAt: Date.now(), updatedAt: Date.now(), messages: [], projectId: pid, pinned: false };
        chats.push(c);
        currentId = c.id;
        try { localStorage.setItem(LS_CURRENT, c.id); } catch (e) { /* ignore */ }
      }
    }
    return c;
  }
  function makeTitle(text, imgCount) {
    let t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) t = imgCount ? '사진 문제' : '새 대화';
    return t.length > 28 ? t.slice(0, 28) + '…' : t;
  }
  function cleanPreview(s, n) {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  /* ───────────────────────── 초안 · 임시저장 ───────────────────────── */
  let pendingImages = [];   // [{id, url, width, height}]
  let pendingFiles = [];    // [{id, name, size, text, truncated}]
  let inFlight = null;      // {userMsgId, asstId, chatId, text, items, files, committed}
  let imgBusy = 0;
  let editingMsgId = null;  // 수정 중인 사용자 메시지 id

  function saveDraft(text) {
    try { localStorage.setItem(LS_DRAFT, text || ''); } catch (e) { /* ignore */ }
  }
  function readDraft() {
    try { return localStorage.getItem(LS_DRAFT) || ''; } catch (e) { return ''; }
  }
  function persistPendingNow() {
    try {
      idbPut(DRAFT_STORE, 'pendingImages', pendingImages.map(p => ({ id: p.id, url: p.url, width: p.width, height: p.height })));
      idbPut(DRAFT_STORE, 'pendingFiles', pendingFiles.map(f => ({ id: f.id, name: f.name, size: f.size, text: f.text, truncated: !!f.truncated })));
    } catch (e) { /* ignore */ }
  }

  /* ───────────────────────── 사진 처리 (선명화 + 2048px) ───────────────────────── */
  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('사진을 열지 못했어'));
      img.src = url;
    });
  }
  function clampByte(v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }

  // 오토 레벨(1%·99% 퍼센타일 스트레치) — 어두운 조명·그림자 보정
  function applyAutoLevels(data, lumOut) {
    const histR = new Uint32Array(256), histG = new Uint32Array(256), histB = new Uint32Array(256);
    const n = data.length >> 2;
    const stepPx = n > 1800000 ? 2 : 1;
    let cnt = 0;
    for (let i = 0; i < data.length; i += 4 * stepPx) { histR[data[i]]++; histG[data[i + 1]]++; histB[data[i + 2]]++; cnt++; }
    const hists = [histR, histG, histB];
    const luts = [];
    for (let c = 0; c < 3; c++) {
      const h = hists[c];
      const loTarget = cnt * 0.01, hiTarget = cnt * 0.99;
      let acc = 0, lo = 0, hi = 255;
      for (let v = 0; v < 256; v++) { acc += h[v]; if (acc >= loTarget) { lo = v; break; } }
      acc = 0;
      for (let v = 0; v < 256; v++) { acc += h[v]; if (acc >= hiTarget) { hi = v; break; } }
      if (hi - lo < 12) { lo = 0; hi = 255; }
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
      for (let i = 0; i < data.length; i += 4) { data[i] = lr[data[i]]; data[i + 1] = lg[data[i + 1]]; data[i + 2] = lb[data[i + 2]]; }
    }
  }
  function fillLuma(data, lum) {
    for (let p = 0, i = 0, n = data.length >> 2; p < n; p++, i += 4) lum[p] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29 + 128) >> 8;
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
  function applyUnsharpMaskLuma(data, w, h, amount, threshold, lumIn) {
    const n = w * h;
    if (n < 9) return;
    const lum = lumIn || new Uint8Array(n);
    const blur = new Uint8Array(n);
    if (!lumIn) for (let p = 0, i = 0; p < n; p++, i += 4) lum[p] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29 + 128) >> 8;
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = row + x;
        blur[p] = (lum[p - w - 1] + 2 * lum[p - w] + lum[p - w + 1] +
                   2 * lum[p - 1] + 4 * lum[p] + 2 * lum[p + 1] +
                   lum[p + w - 1] + 2 * lum[p + w] + lum[p + w + 1] + 8) >> 4;
      }
    }
    for (let x = 0; x < w; x++) { blur[x] = lum[x]; blur[(h - 1) * w + x] = lum[(h - 1) * w + x]; }
    for (let y = 0; y < h; y++) { blur[y * w] = lum[y * w]; blur[y * w + w - 1] = lum[y * w + w - 1]; }
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      let d = lum[p] - blur[p];
      if (d > threshold) d -= threshold;
      else if (d < -threshold) d += threshold;
      else continue;
      let delta = (d * amount) | 0;
      if (delta > 48) delta = 48; else if (delta < -48) delta = -48;
      data[i] = data[i] + delta; data[i + 1] = data[i + 1] + delta; data[i + 2] = data[i + 2] + delta;
    }
  }

  // 문서 사진: 긴 변 2048px 로 맞춰 오토레벨 → 국소 대비 → 언샤프 → JPEG 0.92 dataURL
  async function processPhoto(file) {
    if (!file || !/^image\//.test(file.type || '')) throw new Error('이미지 파일만 넣을 수 있어');
    if (file.size > 30 * 1024 * 1024) throw new Error('사진이 너무 커 (최대 30MB)');
    const url = URL.createObjectURL(file);
    let img;
    try { img = await loadImage(url); } finally { URL.revokeObjectURL(url); }
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) throw new Error('사진 크기를 읽지 못했어');
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    try {
      const idata = ctx.getImageData(0, 0, w, h);
      const lum = new Uint8Array(w * h);
      applyAutoLevels(idata.data, lum);
      applyLocalContrastLuma(idata.data, w, h, 0.34, lum);
      fillLuma(idata.data, lum);
      applyUnsharpMaskLuma(idata.data, w, h, 0.95, 2, lum);
      ctx.putImageData(idata, 0, 0);
    } catch (e) { /* 픽셀 보정 실패 시 원본 리사이즈만 */ }
    return { id: uid(), url: c.toDataURL('image/jpeg', IMAGE_QUALITY), width: w, height: h };
  }

  /* ───────────────────────── 마크다운 + LaTeX ───────────────────────── */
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
          elm.setAttribute('href', href); elm.setAttribute('target', '_blank'); elm.setAttribute('rel', 'noopener noreferrer');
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
        try { html = window.katex.renderToString(item.tex, { displayMode: !!item.display, throwOnError: false, strict: 'ignore', trust: false }); } catch (e) { html = null; }
        if (katexCache.size > 400) katexCache.clear();
        katexCache.set(key, html);
      }
      if (html) { span.innerHTML = html; return span; }
    }
    span.textContent = (item.display ? '$$' : '$') + item.tex + (item.display ? '$$' : '$');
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

  const NUM_HEAD_RE = /(금액|가액|원가|잔액|합계|소계|차변|대변|수량|비율|율|단가|가격|시가|공정가치|장부금액|현재가치|미래가치|기간|연수|세율|할인율|수익률|이자율|이자|배당|점수|총액|증가액|감소액|차이|차익|손익|이익|손실|비용|매출|NPV|IRR|WACC|PV|FV|베타|β)/i;
  function numericCellScore(td) {
    const cl = td.cloneNode(true);
    cl.querySelectorAll('.katex-mathml').forEach(n => n.remove());
    const t = (cl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t) return null;
    if (/^[-—–‐·]+$/.test(t)) return null;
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
        if (th && th.hasAttribute('align')) continue;
        const cells = bodyRows.map(r => r.children[c]).filter(Boolean);
        let checked = 0, numeric = 0;
        cells.forEach(td => {
          const ok = numericCellScore(td);
          if (ok === null) return;
          checked++;
          if (ok) numeric++;
        });
        if (!checked || numeric / checked < 0.6) continue;
        if (c === 0 && !(th && NUM_HEAD_RE.test(th.textContent || ''))) continue;
        if (th) th.classList.add('num');
        cells.forEach(td => td.classList.add('num'));
      }
    });
  }

  function tagMathParagraphs(root) {
    root.querySelectorAll('p').forEach(p => {
      const kids = Array.from(p.childNodes).filter(n => !(n.nodeType === 3 && !n.nodeValue.trim()));
      if (kids.length === 1 && kids[0].classList && kids[0].classList.contains('math-display')) p.classList.add('math-only');
    });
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
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      t.replaceWith(box);
      box.appendChild(wrap);
      wrap.appendChild(t);
    });
    if (ex.math.length) replaceMath(container, ex.math);
    decorateTables(container);
    tagMathParagraphs(container);
    return container.innerHTML;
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
      if (u.pathname === '/' || u.pathname === '') b = u.origin + '/v1';
    } catch (e) { /* 그대로 */ }
    return b;
  }

  // 현재 Base URL이 APIMaster(구)인지에 따라 단가표·수수료·캐시율을 고른다
  function isApiMasterBase(b) { return /apimaster\.ai/i.test(String(b == null ? (settings.baseUrl || '') : b)); }
  function isUnoRouterBase(b) { return /unorouter\.com/i.test(String(b == null ? (settings.baseUrl || '') : b)); }
  function priceFor(model) { return (isApiMasterBase() ? PRICES_APIMASTER : PRICES)[model] || null; }
  function feeFor() { return isApiMasterBase() ? APIMASTER_FEE : 1; }
  function cacheRateFor() { return isApiMasterBase() ? APIMASTER_CACHE_RATE : UNOROUTER_CACHE_RATE; }
  function makeUsage(u, model) {
    if (!u || typeof u !== 'object') return null;
    let prompt = num(u.prompt_tokens != null ? u.prompt_tokens : u.input_tokens);
    const cacheRead = num(u.cache_read_input_tokens);
    let cached = num(
      (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) != null ? u.prompt_tokens_details.cached_tokens :
      (u.input_tokens_details && u.input_tokens_details.cached_tokens) != null ? u.input_tokens_details.cached_tokens :
      cacheRead
    );
    if (cacheRead && cacheRead > prompt) prompt = cacheRead;
    const completion = num(u.completion_tokens != null ? u.completion_tokens : u.output_tokens);
    const reasoning = num(u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens);
    const total = num(u.total_tokens != null ? u.total_tokens : prompt + completion);
    const price = priceFor(model);
    let cost = null;
    if (price) {
      const uncached = Math.max(0, prompt - cached);
      cost = (uncached * price[0] + cached * price[0] * cacheRateFor() + completion * price[1]) / 1e6 * feeFor();
    }
    return { prompt, cached, completion, reasoning, total, cost };
  }
  function addUsage(a, b) {
    if (!a) return b;
    if (!b) return a;
    const cost = (a.cost != null && b.cost != null) ? (a.cost + b.cost) : (a.cost != null ? a.cost : b.cost);
    return {
      prompt: num(a.prompt) + num(b.prompt), cached: num(a.cached) + num(b.cached),
      completion: num(a.completion) + num(b.completion), reasoning: num(a.reasoning) + num(b.reasoning),
      total: num(a.total) + num(b.total), cost: cost,
    };
  }
  function mergeBilling(acc, b) {
    if (!b || typeof b !== 'object') return acc;
    if (!acc) {
      return {
        model: b.model || '', channel_id: b.channel_id, fallback_used: !!b.fallback_used,
        total_cost: num(b.total_cost), input_tokens: num(b.input_tokens), output_tokens: num(b.output_tokens),
        reasoning_tokens: num(b.reasoning_tokens), rounds: 1,
      };
    }
    acc.total_cost = num(acc.total_cost) + num(b.total_cost);
    acc.input_tokens = num(acc.input_tokens) + num(b.input_tokens);
    acc.output_tokens = num(acc.output_tokens) + num(b.output_tokens);
    acc.reasoning_tokens = num(acc.reasoning_tokens) + num(b.reasoning_tokens);
    acc.fallback_used = !!(acc.fallback_used || b.fallback_used);
    if (b.channel_id != null) acc.channel_id = b.channel_id;
    acc.rounds = num(acc.rounds) + 1;
    return acc;
  }

  function fileBlockText(files) {
    return (files || []).map(f => '[첨부 파일: ' + (f.name || 'file') + ']\n' + (f.text || '')).join('\n\n');
  }
  function buildApiMessages(chat) {
    const msgs = [];
    const source = chat.messages.filter(m => !m.error && ((m.content && String(m.content).trim()) || (m.images && m.images.length) || (m.files && m.files.length)));
    const slice = source.slice(-HISTORY_LIMIT);
    // 16개 경계가 assistant 메시지 중간에 걸리면 문맥이 assistant로 시작할 수 있어 user부터 시작하도록 맞춘다
    while (slice.length && slice[0].role !== 'user') slice.shift();
    for (const m of slice) {
      if (m.role === 'user') {
        let text = m.content || '';
        if (m.files && m.files.length) {
          const fb = fileBlockText(m.files);
          text = text ? (text + '\n\n' + fb) : fb;
        }
        if (m.images && m.images.length) {
          const parts = [];
          if (text) parts.push({ type: 'text', text: text });
          m.images.forEach((url) => parts.push({ type: 'image_url', image_url: { url: url, detail: 'high' } }));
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

  // 프로젝트에 사용자가 직접 넣은 지침·참고 파일이 있을 때만 system 메시지를 만든다. 둘 다 비면 null(쌩 전송 유지)
  async function buildProjectSystem(chat) {
    const p = chat && chat.projectId ? getProject(chat.projectId) : null;
    if (!p) return null;
    const parts = [];
    const instr = String(p.instructions || '').trim();
    if (instr) parts.push(instr);
    const files = Array.isArray(p.files) ? p.files : [];
    let budget = MAX_CONTEXT_CHARS;
    if (files.length) {
      const blocks = [];
      for (const f of files) {
        if (budget <= 0) break;
        const rec = await idbGet(PROJECT_FILE_STORE, f.id);
        const text = rec && rec.text ? String(rec.text) : '';
        if (!text) continue;
        const cut = text.length > budget ? text.slice(0, budget) : text;
        budget -= cut.length;
        blocks.push('[참고 파일: ' + (f.name || 'file') + ']\n' + cut);
      }
      if (blocks.length) parts.push('아래는 이 프로젝트의 참고 파일이야. 답할 때 참고해.\n\n' + blocks.join('\n\n'));
    }
    return parts.length ? parts.join('\n\n') : null;
  }

  // system 컨텍스트: (강사 모드면) 강사 통합 프롬프트 원문 → 프로젝트 지침·파일 → 맞춤형 지침 → 저장된 메모리 → 채팅 기록 참조.
  // 강사 모드가 아니고(쌩) 아무것도 없으면 null → system 메시지 없이 쌩 전송.
  async function buildSystemContext(chat) {
    const parts = [];
    // 프롬프트 모드: 'instructor'(기본)면 강사 통합 프롬프트 원문을 한 글자도 바꾸지 않고 첫 부분에 그대로 넣는다
    if (settings.promptMode !== 'raw') parts.push(INSTRUCTOR_PROMPT);
    // 프로젝트 지침·참고 파일 (임시 채팅 제외)
    let proj = null;
    if (!chat.temp) {
      proj = await buildProjectSystem(chat);
      if (proj) parts.push(proj);
    }
    // 전역 맞춤형 지침 (비었으면 아무것도 안 넣음)
    const ci = String(settings.customInstructions || '').trim();
    if (ci) parts.push(ci);
    if (!chat.temp && settings.memoryRef && memories.length) {
      let list = memories;
      // 방금 '기억해 줘: …' 명령 메시지 자체에는 그 메모리를 중복으로 붙이지 않는다
      const lastU = chat.messages.slice().reverse().find(m => m.role === 'user');
      if (lastU && lastU.content) {
        const cmd = extractMemoryCommand(lastU.content);
        if (cmd) { const norm = cmd.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_CHARS); list = list.filter(m => m.text !== norm); }
      }
      if (list.length) {
        const items = list.slice(-60).map(m => '- ' + m.text);
        parts.push('아래는 사용자가 저장해 둔 기억(메모리)이야. 답할 때 참고해.\n' + items.join('\n'));
      }
    }
    if (!chat.temp && settings.historyRef) {
      const others = sortedChats(chats).filter(c => !c.temp && c.id !== chat.id && c.messages && c.messages.length).slice(0, 6);
      if (others.length) {
        const lines = others.map(c => {
          let lastQ = '';
          for (let i = c.messages.length - 1; i >= 0; i--) {
            const m = c.messages[i];
            if (m.role === 'user' && m.content) { lastQ = String(m.content).replace(/\s+/g, ' ').slice(0, 120); break; }
          }
          return '- ' + (c.title || '새 대화') + (lastQ ? ' / 마지막 질문: ' + lastQ : '');
        });
        parts.push('아래는 사용자의 최근 다른 대화 목록이야. 필요할 때만 참고해.\n' + lines.join('\n'));
      }
    }
    // 오답 부검 요청이면 이번 턴에만 '처음 틀린 줄 + 원인 1개' 판정 지시를 system 맨 뒤에 붙인다
    const lastUser = chat.messages.slice().reverse().find(m => m.role === 'user');
    if (lastUser && lastUser.postmortem) parts.push(PM_PROMPT);
    return parts.length ? parts.join('\n\n') : null;
  }

  async function fetchWithRetry(url, payload, signal, model, state) {
    const p = Object.assign({}, payload);
    let changes = 0;      // 400/422 폴백(추론 강도·도구·stream_options·stream) 횟수
    let netRetries = 0;   // 429·5xx 재시도 횟수
    while (true) {
      // 연결 타임아웃: 응답 헤더가 connectTimeoutMs 안에 안 오면 멈춘다.
      // 바깥 signal(중단 버튼)이 울리면 이 요청의 컨트롤러로 전달해 fetch 본문 읽기까지 같이 중단된다.
      const ac = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; try { ac.abort(); } catch (e) { /* ignore */ } }, connectTimeoutMs);
      const onOuterAbort = () => { try { ac.abort(); } catch (e) { /* ignore */ } };
      if (signal) {
        if (signal.aborted) onOuterAbort();
        else signal.addEventListener('abort', onOuterAbort, { once: true });
      }
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: (function () {
            const h = {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer ' + settings.apiKey.trim(),
            };
            // 청구 메타 헤더는 APIMaster일 때만 (UnoRouter는 표준 헤더만 보낸다)
            if (isApiMasterBase()) h['X-APIMaster-Include-Billing'] = 'true';
            return h;
          })(),
          body: JSON.stringify(p),
          signal: ac.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        if (signal && signal.aborted) { const ae = new Error('aborted'); ae.name = 'AbortError'; throw ae; }
        if (timedOut) throw new ApiError(0, 'TIMEOUT_HEADERS');
        if (e && e.name === 'AbortError') throw e;
        throw new ApiError(0, 'NETWORK', (e && e.message) || '');
      }
      clearTimeout(timer);
      if (res.ok) return res;

      let errText = '';
      try { errText = await res.text(); } catch (e) { /* ignore */ }
      let msg = errText;
      try {
        const j = JSON.parse(errText);
        msg = (j.error && (j.error.message || j.error)) || j.message || errText;
      } catch (e) { /* text 그대로 */ }
      msg = String(msg || ('HTTP ' + res.status));
      const lower = (msg + ' ' + errText).toLowerCase();
      let changed = false;

      if (res.status === 400 || res.status === 422) {
        if (p.reasoning_effort && lower.indexOf('reasoning_effort') !== -1) {
          if (p.reasoning_effort !== 'low') {
            // high·xhigh 등을 거부하면 일단 low로 낮춰 재시도 (모델 전체에서 추론을 끄지 않는다)
            p.reasoning_effort = 'low';
            state.effortFallback = true;
          } else {
            delete p.reasoning_effort;
            if (settings.noEffortModels.indexOf(model) === -1) { settings.noEffortModels.push(model); saveSettings(); }
            state.effortDropped = true;
          }
          changed = true;
        } else if (p.tools && /tool|function/.test(lower)) {
          delete p.tools; delete p.tool_choice; delete p.functions; delete p.function_call;
          state.toolsDropped = true;
          changed = true;
        } else if (p.stream_options && (lower.indexOf('stream_options') !== -1 || lower.indexOf('include_usage') !== -1)) {
          delete p.stream_options;
          state.usageDropped = true;
          changed = true;
        } else if (p.stream === true && /\bstream\b/.test(lower) && lower.indexOf('stream_options') === -1) {
          p.stream = false;
          delete p.stream_options;
          changed = true;
        }
      }
      // 폴백 변경은 넉넉히(최대 6회) 허용하고, 네트워크성 재시도 예산과 따로 센다
      if (changed) {
        changes++;
        if (changes > 6) throw new ApiError(res.status, msg, errText);
        continue;
      }

      // 서버 일시 오류·한도 초과는 잠깐 기다렸다 최대 2번 다시
      if ((res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) && netRetries < 2) {
        await sleep(res.status === 429 ? 2500 : 1200 * (netRetries + 1), signal);
        netRetries++;
        continue;
      }
      throw new ApiError(res.status, msg, errText);
    }
  }

  function describeError(err) {
    if (err && err.name === 'ApiError') {
      if (err.status === 0 && err.message === 'TIMEOUT_HEADERS') return '서버가 ' + Math.round(connectTimeoutMs / 1000) + '초 안에 응답을 시작하지 않아서 멈췄어. 인터넷 연결을 확인하고 다시 시도해줘.';
      if (err.status === 0 && err.message === 'TIMEOUT_STREAM') return '답변이 ' + Math.round(streamIdleTimeoutMs / 1000) + '초 넘게 멈춰 있어서 끊었어. 여기까지 받은 내용은 저장돼 있어 — 다시 시도해줘.';
      if (err.status === 0 && /^STREAM_ERROR:/.test(String(err.message || ''))) return '답변을 받는 중에 연결이 끊겼어' + (String(err.message).replace(/^STREAM_ERROR:\s*/, '').slice(0, 140) ? ' (' + String(err.message).replace(/^STREAM_ERROR:\s*/, '').slice(0, 140) + ')' : '') + '. 다시 시도해줘.';
      if (err.status === 0 && err.message === '빈 응답을 받았어') return '답이 비어 있어. 모델이 빈 응답을 보냈어 — 다시 시도해줘.';
      if (err.status === 0 && err.message === 'BAD_JSON') return '응답을 해석하지 못했어. 잠시 뒤 다시 시도해줘.';
      if (err.status === 401 || err.status === 403) return 'API 키가 거부됐어 (HTTP ' + err.status + '). 설정에서 키를 다시 확인해줘.' + (err.message ? ' · ' + String(err.message).slice(0, 160) : '');
      if (err.status === 402) return '한도·가격 제한에 걸렸어 (HTTP 402): ' + String(err.message || '').slice(0, 200);
      if (err.status === 404) return 'API 주소가 맞는지 확인해줘 (HTTP 404). 설정의 Base URL을 봐줘.';
      if (err.status === 429) return '요청 한도에 걸렸어 (HTTP 429). 잠깐 뒤 다시 시도해줘.';
      if (err.status === 0 && err.message === 'NETWORK') return '네트워크 연결에 실패했어. 인터넷 연결을 확인해줘.';
      if (err.status >= 500) return '서버 오류가 났어 (HTTP ' + err.status + '). 잠시 뒤 다시 시도해줘.';
      if (err.status === 0) return String(err.message || '오류');
      return 'API 오류 (HTTP ' + err.status + '): ' + String(err.message).slice(0, 300);
    }
    const m = (err && err.message) || String(err);
    if (/network|failed to fetch|load failed/i.test(String(m))) return '네트워크 연결이 끊겼어. 인터넷 연결을 확인해줘.';
    return '오류: ' + m;
  }
  // 실패 토스트에 들어가는 짧은 원인 꼬리표
  function shortErrorTag(err) {
    if (err && err.name === 'ApiError') {
      const m = String(err.message || '');
      if (m === 'NETWORK') return '네트워크 오류';
      if (m === 'TIMEOUT_HEADERS') return '응답 시간 초과';
      if (m === 'TIMEOUT_STREAM') return '응답 멈춤';
      if (m === 'BAD_JSON') return '응답 해석 실패';
      if (/^STREAM_ERROR/.test(m)) return '연결 끊김';
      if (err.status) return 'HTTP ' + err.status;
      return m.slice(0, 30) || '오류';
    }
    return (err && err.name === 'AbortError') ? '중단' : '오류';
  }

  async function readStream(res, asst, onDelta, toolAcc) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let lastRender = 0;

    const handleLine = (line) => {
      line = String(line || '').trim();
      if (!line) return;
      let data;
      if (line.indexOf('data:') === 0) data = line.slice(5).trim();
      else if (line[0] === '{' && line[line.length - 1] === '}') data = line; // 게이트웨이가 SSE 대신 JSON 줄을 흘릴 때
      else return;
      if (!data || data === '[DONE]') return;
      let j;
      try { j = JSON.parse(data); } catch (e) { return; }
      if (j && j.error) {
        const em = (j.error && j.error.message) || JSON.stringify(j.error);
        throw new ApiError(0, 'STREAM_ERROR: ' + em);
      }
      if (j && j.usage) asst._roundUsage = makeUsage(j.usage, asst.model);
      if (j && j.apimaster_billing) asst.billing = mergeBilling(asst.billing, j.apimaster_billing);
      const choice = j && j.choices && j.choices[0];
      if (!choice) return;
      const d = choice.delta || choice.message || {};
      if (typeof d.reasoning_content === 'string') asst.reasoning += d.reasoning_content;
      else if (typeof d.reasoning === 'string') asst.reasoning += d.reasoning;
      if (typeof d.content === 'string') asst.content += d.content;
      else if (Array.isArray(d.content)) {
        for (const part of d.content) if (part && typeof part.text === 'string') asst.content += part.text;
      }
      if (toolAcc && Array.isArray(d.tool_calls)) {
        for (const tc of d.tool_calls) {
          if (!tc) continue;
          const idx = (tc.index != null) ? tc.index : toolAcc.list.length;
          let cur = toolAcc.list[idx];
          if (!cur) { cur = { id: '', name: '', args: '' }; toolAcc.list[idx] = cur; }
          if (tc.id) cur.id = tc.id;
          const fn = tc.function || tc;
          if (fn.name) cur.name = fn.name;
          if (typeof fn.arguments === 'string') cur.args += fn.arguments;
          else if (fn.arguments && typeof fn.arguments === 'object') cur.args += JSON.stringify(fn.arguments);
        }
      }
      if (choice.finish_reason) asst.finish = choice.finish_reason;
    };

    // 스트림 무응답 타임아웃: 마지막 조각 이후 streamIdleTimeoutMs 동안 아무것도 안 오면 끊는다 (부분 내용은 유지)
    let idleTimer = null;
    let timedOut = false;
    const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
    const armIdle = () => {
      clearIdle();
      idleTimer = setTimeout(() => {
        timedOut = true;
        try { const cp = reader.cancel(); if (cp && cp.catch) cp.catch(() => {}); } catch (x) { /* ignore */ }
      }, streamIdleTimeoutMs);
    };

    try {
      armIdle();
      while (true) {
        const r = await reader.read();
        if (r.done) break;
        armIdle();
        buf += dec.decode(r.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          handleLine(line);
        }
        const now = performance.now();
        // 긴 답변은 마크다운·KaTeX를 매번 다시 그리느라 느려지지 않게 갱신 간격을 늘린다
        const len = asst.content.length;
        const gap = len > 8000 ? 220 : (len > 2500 ? 140 : 80);
        if (now - lastRender > gap) {
          lastRender = now;
          if (onDelta) onDelta(asst);
        }
      }
      if (timedOut) throw new ApiError(0, 'TIMEOUT_STREAM');
      buf += dec.decode();
      if (buf.trim()) handleLine(buf);
    } catch (e) {
      clearIdle();
      try { const cp = reader.cancel(); if (cp && cp.catch) cp.catch(() => {}); } catch (x) { /* ignore */ }
      if (timedOut) throw new ApiError(0, 'TIMEOUT_STREAM');
      throw e;
    } finally { clearIdle(); }
  }

  let streaming = null;   // {chatId, msgId, ctrl}
  let stopStreamFn = null;
  let lastStreamSave = 0;

  function commitInFlightSend() {
    if (!inFlight || inFlight.committed) return;
    inFlight.committed = true;
    // 전송 직후 사용자가 다음 질문을 입력했을 수 있으니 지금 입력창 내용을 저장한다 (''로 덮어쓰지 않음)
    saveDraft(inputEl.value || '');
    try { localStorage.removeItem(LS_INFLIGHT); } catch (e) { /* ignore */ }
  }
  // 반환: true=질문·사진을 입력창에 되돌림, 'kept'=대화에 남기고 다시 시도 버튼, false=해당 없음
  function rollbackInFlightSend(chat, asst, err, isAbort) {
    if (!inFlight || inFlight.committed) return false;
    if (inFlight.chatId !== chat.id || inFlight.asstId !== asst.id) return false;
    const f = inFlight;
    inFlight = null;
    // 답변을 기다리는 동안 다음 질문을 입력하기 시작했으면: 입력창은 그대로 두고 보낸 질문은 대화에 남겨 '다시 시도'로
    const typed = inputEl.value.trim();
    if (typed && typed !== (f.text || '').trim()) {
      asst.error = isAbort ? '중단됐어. 다시 시도해줘.' : describeError(err);
      asst.canRetry = true;
      saveChats();
      try { localStorage.removeItem(LS_INFLIGHT); } catch (e) { /* ignore */ }
      return 'kept';
    }
    const ai = chat.messages.findIndex(m => m.id === f.asstId);
    if (ai >= 0) chat.messages.splice(ai, 1);
    const ui = chat.messages.findIndex(m => m.id === f.userMsgId);
    if (ui >= 0) chat.messages.splice(ui, 1);
    if (!chat.messages.length) {
      const ci = chats.findIndex(c => c.id === chat.id);
      if (ci >= 0) chats.splice(ci, 1);
      if (f.newChat) currentId = null;
      else {
        const rest = chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        currentId = rest.length ? rest[0].id : null;
      }
      try { if (currentId) localStorage.setItem(LS_CURRENT, currentId); else localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
    } else {
      currentId = chat.id;
    }
    // 질문·사진·파일을 입력창에 그대로 복원
    inputEl.value = f.text || '';
    autoGrow();
    pendingImages = (f.items || []).slice();
    pendingFiles = (f.files || []).slice();
    renderAttachments();
    persistPendingNow();
    saveDraft(inputEl.value);
    updateSendBtn();
    saveChats();
    // LS_INFLIGHT 제거는 마지막에: 새로고침이 겹쳐도 새 페이지가 '롤백됨' 상태를 온전히 보도록
    try { localStorage.removeItem(LS_INFLIGHT); } catch (e) { /* ignore */ }
    return true;
  }

  async function runStream(chat, asst) {
    const ctrl = new AbortController();
    streaming = { chatId: chat.id, msgId: asst.id, ctrl: ctrl };
    stopStreamFn = () => { try { ctrl.abort(); } catch (e) { /* ignore */ } };
    lastStreamSave = 0;
    updateSendBtn();
    updateHeader();

    const model = asst.model;
    const url = normalizeBase() + '/chat/completions';
    const flags = { effortDropped: false, effortFallback: false, toolsDropped: false };
    try {
      const sysMsg = await buildSystemContext(chat);
      const baseMessages = buildApiMessages(chat);
      if (sysMsg) baseMessages.unshift({ role: 'system', content: sysMsg });
      const toolHistory = [];
      let round = 0;
      while (true) {
        const state = {};
        const we = asst.effort && asst.effort !== 'none' && settings.noEffortModels.indexOf(model) === -1;
        const payload = {
          model: model,
          messages: baseMessages.concat(toolHistory),
          stream: true,
          stream_options: { include_usage: true },
        };
        if (we) payload.reasoning_effort = apiEffort(asst.effort);
        const useTools = !!settings.calcTool && round < MAX_TOOL_ROUNDS;
        if (useTools) { payload.tools = CALC_TOOL; payload.tool_choice = 'auto'; }
        const res = await fetchWithRetry(url, payload, ctrl.signal, model, state);
        flags.effortDropped = flags.effortDropped || !!state.effortDropped;
        flags.effortFallback = flags.effortFallback || !!state.effortFallback;
        flags.toolsDropped = flags.toolsDropped || !!state.toolsDropped;
        const toolAcc = { list: [] };
        asst._roundUsage = null;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.indexOf('json') !== -1) {
          let data;
          try { data = await res.json(); } catch (pe) { throw new ApiError(0, 'BAD_JSON'); }
          if (data && data.error) throw new ApiError(0, String((data.error && data.error.message) || JSON.stringify(data.error)));
          const choice = data && data.choices && data.choices[0];
          const msg = (choice && (choice.message || choice.delta)) || {};
          if (typeof msg.reasoning_content === 'string') asst.reasoning += msg.reasoning_content;
          else if (typeof msg.reasoning === 'string') asst.reasoning += msg.reasoning;
          if (typeof msg.content === 'string') asst.content += msg.content;
          else if (Array.isArray(msg.content)) asst.content += msg.content.map(p => (p && p.text) || '').join('');
          if (Array.isArray(msg.tool_calls)) {
            msg.tool_calls.forEach((tc, idx) => {
              const fn = tc && (tc.function || tc);
              toolAcc.list.push({ id: (tc && tc.id) || '', name: (fn && fn.name) || '', args: (typeof (fn && fn.arguments) === 'string') ? fn.arguments : JSON.stringify((fn && fn.arguments) || {}) });
            });
          }
          asst.finish = (choice && choice.finish_reason) || null;
          if (data && data.usage) asst._roundUsage = makeUsage(data.usage, model);
          if (data && data.apimaster_billing) asst.billing = mergeBilling(asst.billing, data.apimaster_billing);
          if (asst.content || asst.reasoning) commitInFlightSend();
        } else {
          if (!res.body || typeof res.body.getReader !== 'function') throw new ApiError(0, '빈 응답을 받았어');
          await readStream(res, asst, () => {
            if (asst.content || asst.reasoning) commitInFlightSend();
            updateStreamingMessage(chat, asst, false);
          }, toolAcc);
          if (asst.content || asst.reasoning) commitInFlightSend();
        }
        if (asst._roundUsage) asst.usage = addUsage(asst.usage, asst._roundUsage);
        asst._roundUsage = null;
        const tcList = toolAcc.list.filter(c => c && c.name);
        if (useTools && tcList.length && round < MAX_TOOL_ROUNDS) {
          round++;
          asst.toolBusy = true;
          const calls = tcList.map((c, idx) => ({ id: c.id || ('call_' + Date.now().toString(36) + '_' + idx), name: c.name, args: c.args || '{}' }));
          toolHistory.push({ role: 'assistant', content: asst.content ? asst.content : null, tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) });
          for (const c of calls) {
            let out;
            if (c.name !== 'calc') out = 'error: unknown tool';
            else {
              let expr = '';
              try { const a = JSON.parse(c.args || '{}'); expr = String((a && (a.expr != null ? a.expr : a.expression)) || ''); } catch (e) { out = 'error: bad arguments json'; }
              if (out === undefined) {
                try { const val = calcEval(expr); out = fmtCalc(val); }
                catch (e) { out = 'error: ' + ((e && e.message) || 'calc failed'); }
              }
              if (!asst.toolCalls) asst.toolCalls = [];
              asst.toolCalls.push({ expr: expr, result: out });
            }
            toolHistory.push({ role: 'tool', tool_call_id: c.id, content: String(out) });
          }
          asst.content = '';
          updateStreamingMessage(chat, asst, false);
          saveChats();
          continue;
        }
        break;
      }
      asst.toolBusy = false;
      if (!asst.content && !asst.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      // 생각 과정만 오고 본문이 없이 끝난 경우: 그냥 두면 답이 없는 화면이 되니 오류·다시 시도로 표시
      if (!asst.content) { asst.error = '본문 없이 생각 과정만 받고 끝났어. 다시 시도해줘.'; asst.canRetry = true; }
      if (flags.effortDropped) asst.note = '이 모델은 추론 강도 설정을 거부해서 빼고 답했어';
      else if (flags.effortFallback) asst.note = '이 모델이 고른 추론 강도를 거부해서 low로 낮춰서 답했어';
      if (flags.toolsDropped) asst.note = (asst.note ? asst.note + ' · ' : '') + '이 모델은 계산 도구(calc)를 거부해서 빼고 답했어';
      // 오답 부검 요청이면 답변에서 '처음 틀린 줄 + 원인 1개'를 읽어 노트에 저장한다 (임시 채팅은 표시만 하고 저장 안 함)
      if (asst.postmortem && asst.content) {
        if (chat.temp) {
          asst.note = (asst.note ? asst.note + ' · ' : '') + '임시 채팅이라 오답 노트에는 저장하지 않았어';
        } else {
          const pm = recordPostmortemFromAnswer(chat, asst);
          if (pm) {
            asst.postmortemId = pm.rec.id;
            if (!pm.parsed) toast('형식을 못 읽어 보류로 저장했어 · 노트에서 고칠 수 있어', 2400);
          }
        }
      }
    } catch (err) {
      const isAbort = !!(err && err.name === 'AbortError');
      const rb = rollbackInFlightSend(chat, asst, err, isAbort);
      if (rb === true) {
        if (isAbort) toast('중단했어 · 질문과 사진은 입력창에 그대로 있어', 2400);
        else toast('전송 실패(' + shortErrorTag(err) + ') · 질문과 사진은 입력창에 그대로 있어', 2800);
      } else if (rb === 'kept') {
        toast(isAbort ? '중단했어 · 보낸 질문은 대화에 남겨뒀어' : '전송 실패 · 보낸 질문은 대화에 남겨뒀어. 다시 시도할 수 있어', 2600);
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
      inFlight = null;
      chat.updatedAt = Date.now();
      saveChats();
      updateSendBtn();
      renderAll();
      scrollBottom(false);
      maybeReloadForUpdate();
    }
  }

  function startAssistant(chat, asst) {
    chat.messages.push(asst);
    chat.updatedAt = Date.now();
    saveChats();
    renderAll();
    scrollBottom(true);
    runStream(chat, asst);
  }

  function sendCurrent() {
    if (streaming) return;
    if (imgBusy > 0) { toast('사진을 처리하는 중이야. 잠깐만', 1400); return; }
    stopDictation(true);
    const text = inputEl.value.trim();
    const items = pendingImages.slice();
    const images = items.map(it => it.url);
    const files = pendingFiles.slice();
    if (!text && !images.length && !files.length) return;
    if (!settings.apiKey || !settings.apiKey.trim()) {
      toast('설정에서 API 키를 먼저 넣어줘');
      openSheet('settings');
      return;
    }
    const prevChat = getCurrentChat();
    const wasPmMode = pmMode;
    let editWasPm = false;
    let editOldId = null;
    let chat;
    if (editingMsgId && prevChat && prevChat.messages.some(m => m.id === editingMsgId)) {
      // 수정 후 다시 보내기: 수정한 메시지와 그 뒤 대화를 걷어내고 새로 시작한다
      const ei = prevChat.messages.findIndex(m => m.id === editingMsgId);
      editOldId = editingMsgId;
      editWasPm = !!prevChat.messages[ei].postmortem;
      const removed = prevChat.messages.splice(ei);
      // 걷어낸 메시지의 사진이 IndexedDB에 고아로 남지 않게 정리
      for (const rm of removed) {
        imgSaved.delete(rm.id);
        if ((rm.images && rm.images.length) || rm.imgCount > 0) idbDel(SENT_IMG_STORE, rm.id);
      }
      chat = prevChat;
      editingMsgId = null;
      renderEditBar();
    } else {
      editingMsgId = null;
      renderEditBar();
      chat = ensureChat();
    }
    const pmForMsg = !!(wasPmMode || editWasPm);
    const userMsg = { id: uid(), role: 'user', content: text, ts: Date.now() };
    if (images.length) { userMsg.images = images.slice(); userMsg.imgCount = images.length; }
    if (files.length) userMsg.files = files.slice();
    if (pmForMsg) userMsg.postmortem = true;
    if (pmForMsg && editOldId) {
      // 수정한 오답 부검 질문에 연결된 기존 기록이 있으면 새 메시지 id로 옮겨 중복 대신 갱신되게
      const prevRec = postmortems.find(r => r.userMsgId && r.userMsgId === editOldId);
      if (prevRec) { prevRec.userMsgId = userMsg.id; savePostmortems(); }
    }
    // 무료 로컬 규칙: '기억해 줘: …' / '메모리: …' 명령이면 메모리에 자동 저장 (API 호출 없음) · 임시 채팅에서는 안 함
    if (settings.autoMemory && !tempMode && !chat.temp && text) {
      const cmd = extractMemoryCommand(text);
      if (cmd) {
        const mem = addMemory(cmd, 'auto');
        if (mem) toast('메모리에 저장했어: ' + cmd.slice(0, 36), 2200);
      }
    }
    chat.messages.push(userMsg);
    if (!chat.title) chat.title = pmForMsg ? ('오답 부검 · ' + makeTitle(text, images.length || files.length)) : makeTitle(text, images.length || files.length);
    chat.updatedAt = Date.now();

    inputEl.value = '';
    autoGrow();
    pendingImages = [];
    pendingFiles = [];
    renderAttachments();
    if (pmMode) { pmMode = false; renderPmBar(); }
    // 보낸 사진·파일은 IDB 대기 목록에서도 비운다 (안 비우면 앱을 다시 열 때 이미 보낸 첨부가 입력창에 되살아난다)
    persistPendingNow();
    updateSendBtn();

    // 프로젝트에 지정한 기본 모델·추론강도가 있으면 그것으로 보낸다
    const pj = chat.projectId ? getProject(chat.projectId) : null;
    const mdl = (pj && pj.defaultModel) || settings.model;
    const eff = (pj && pj.defaultEffort) || settings.effort;
    const asst = { id: uid(), role: 'assistant', content: '', reasoning: '', model: mdl, effort: eff, ts: Date.now(), usage: null, error: null, billing: null, userMsgId: userMsg.id, postmortem: pmForMsg };
    inFlight = { userMsgId: userMsg.id, asstId: asst.id, chatId: chat.id, text: text, items: items, files: files, committed: false, newChat: !prevChat };
    try { localStorage.setItem(LS_INFLIGHT, JSON.stringify({ userMsgId: userMsg.id, asstId: asst.id, chatId: chat.id, ts: Date.now() })); } catch (e) { /* ignore */ }
    saveDraft(text);
    startAssistant(chat, asst);
  }

  function stopOrSend() {
    if (streaming) {
      if (stopStreamFn) stopStreamFn();
    } else {
      sendCurrent();
    }
  }

  // 사진은 localStorage가 아니라 IDB(sentImages)에만 있어서, 다시 보내기·재생성·분기 전에 필요하면 불러온다
  async function hydrateMsgImages(m) {
    if (m && m.imgCount && !(m.images && m.images.length)) {
      const arr = await idbGet(SENT_IMG_STORE, m.id);
      if (Array.isArray(arr) && arr.length) { m.images = arr; imgSaved.add(m.id); }
    }
  }

  // 다시 생성: 같은 질문으로 새 답변. effortOverride 가 있으면 그 추론 강도로 보낸다 (롱프레스 시트)
  async function regenerateAssistant(msgId, effortOverride) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const chat = getCurrentChat();
    if (!chat) return;
    const idx = chat.messages.findIndex(m => m.id === msgId);
    if (idx < 0) return;
    const target = chat.messages[idx];
    if (!target || target.role !== 'assistant') return;
    const prevUser = chat.messages[idx - 1];
    if (!prevUser || prevUser.role !== 'user') { toast('다시 생성할 질문을 찾지 못했어'); return; }
    if (idx < chat.messages.length - 1) {
      if (!confirm('이 답변을 다시 생성하면 그 뒤 대화는 지워져. 계속할까?')) return;
    }
    await hydrateMsgImages(prevUser);
    if (speakingId === msgId) { try { speechSynthesis.cancel(); } catch (e) { /* ignore */ } setSpeaking(null); }
    chat.messages.splice(idx);
    const pj = chat.projectId ? getProject(chat.projectId) : null;
    const mdl = (pj && pj.defaultModel) || settings.model;
    const eff = effortOverride || (pj && pj.defaultEffort) || settings.effort;
    const asst = { id: uid(), role: 'assistant', content: '', reasoning: '', model: mdl, effort: eff, ts: Date.now(), usage: null, error: null, billing: null, userMsgId: prevUser.id, postmortem: !!prevUser.postmortem };
    chat.updatedAt = Date.now();
    startAssistant(chat, asst);
  }

  // 답변 지점까지의 대화를 새 대화로 복제해서 이어가기
  async function branchFromMessage(msgId) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const src = getCurrentChat();
    if (!src) return;
    const idx = src.messages.findIndex(m => m.id === msgId);
    if (idx < 0 || !src.messages[idx] || src.messages[idx].role !== 'assistant') return;
    if (src.temp) { toast('임시 채팅은 분기할 수 없어', 1600); return; }
    const slice = src.messages.slice(0, idx + 1);
    for (const m of slice) await hydrateMsgImages(m);
    const cloned = slice.map(m => {
      const o = Object.assign({}, m);
      o.id = uid();
      if (Array.isArray(m.images)) { o.images = m.images.slice(); o.imgCount = m.images.length; }
      if (Array.isArray(m.files)) o.files = m.files.map(f => Object.assign({}, f));
      if (o.usage) o.usage = Object.assign({}, o.usage);
      if (o.billing) o.billing = Object.assign({}, o.billing);
      return o;
    });
    const nc = {
      id: uid(), title: ((src.title || '새 대화').slice(0, 24) + ' · 분기'), createdAt: Date.now(), updatedAt: Date.now(),
      messages: cloned, projectId: src.projectId || null, pinned: false,
    };
    chats.push(nc);
    currentId = nc.id;
    try { localStorage.setItem(LS_CURRENT, nc.id); } catch (e) { /* ignore */ }
    saveChats();
    renderAll();
    scrollBottom(true);
    toast('이 답변까지 새 대화로 복제했어', 1700);
  }

  async function retryAssistant(msgId) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const chat = getCurrentChat();
    if (!chat) return;
    const idx = chat.messages.findIndex(m => m.id === msgId);
    if (idx < 0) return;
    const failed = chat.messages[idx];
    if (!failed || failed.role !== 'assistant') return;
    const prevUser = chat.messages[idx - 1];
    if (!prevUser || prevUser.role !== 'user') { toast('다시 보낼 질문을 찾지 못했어'); return; }
    await hydrateMsgImages(prevUser);
    chat.messages.splice(idx, 1);
    const asst = { id: uid(), role: 'assistant', content: '', reasoning: '', model: failed.model || settings.model, effort: failed.effort || settings.effort, ts: Date.now(), usage: null, error: null, billing: null, userMsgId: prevUser.id, postmortem: !!prevUser.postmortem };
    chat.updatedAt = Date.now();
    startAssistant(chat, asst);
  }

  /* ───────────────────────── 렌더 ───────────────────────── */
  const appEl = el('app');
  const topbarEl = document.querySelector('.topbar');
  const btnMenu = el('btnMenu');
  const btnModel = el('btnModel');
  const btnNew = el('btnNew');
  const modelNameEl = el('modelName');
  const effortNameEl = el('effortName');
  const chatScroll = el('chatScroll');
  const welcomeEl = el('welcome');
  const welcomeSubEl = el('welcomeSub');
  const messagesEl = el('messages');
  const attachRow = el('attachRow');
  const editBarEl = el('editBar');
  const projectBarEl = el('projectBar');
  const fileInput = el('fileInput');
  const cameraInput = el('cameraInput');
  const docInput = el('docInput');
  const btnPhoto = el('btnPhoto');
  const btnMic = el('btnMic');
  const inputEl = el('input');
  const btnSend = el('btnSend');
  const drawerEl = el('drawer');
  const drawerTitleEl = el('drawerTitle');
  const drawerSearchEl = el('drawerSearch');
  const drawerProjectsEl = el('drawerProjects');
  const projectListEl = el('projectList');
  const projectViewEl = el('projectView');
  const projectViewNameEl = el('projectViewName');
  const projectSubEl = el('projectSub');
  const projectBackBtn = el('projectBack');
  const projectEditBtn = el('projectEdit');
  const projectNewChatBtn = el('projectNewChat');
  const btnNewProject = el('btnNewProject');
  const chatListEl = el('chatList');
  const drawerNew = el('drawerNew');
  const drawerSettings = el('drawerSettings');
  const drawerTheme = el('drawerTheme');
  const modelSheet = el('modelSheet');
  const modelListEl = el('modelList');
  const effortSeg = el('effortSeg');
  const attachSheet = el('attachSheet');
  const chatMenuSheet = el('chatMenuSheet');
  const projectSheet = el('projectSheet');
  const userSheet = el('userSheet');
  const regenSheet = el('regenSheet');
  const regenListEl = el('regenList');
  const settingsSheet = el('settingsSheet');
  const setKey = el('setKey');
  const setBase = el('setBase');
  const themeSeg = el('themeSeg');
  const settingsModelSeg = el('settingsModelSeg');
  const settingsEffortSeg = el('settingsEffortSeg');
  const btnClearAll = el('btnClearAll');
  const messageMeta = el('sheetVer');
  const chatRenameInput = el('chatRenameInput');
  const chatPinBtn = el('chatPinBtn');
  const chatProjectChips = el('chatProjectChips');
  const chatDeleteBtn = el('chatDeleteBtn');
  const projectSheetTitle = el('projectSheetTitle');
  const projName = el('projName');
  const projInstr = el('projInstr');
  const projFilesEl = el('projFiles');
  const projFileInput = el('projFileInput');
  const projAddFile = el('projAddFile');
  const projSave = el('projSave');
  const projDelete = el('projDelete');
  const userCopyBtn = el('userCopy');
  const userEditBtn = el('userEdit');
  const editCancelBtn = el('editCancel');
  const memorySheet = el('memorySheet');
  const memInput = el('memInput');
  const memAdd = el('memAdd');
  const memListEl = el('memList');
  const memClear = el('memClear');
  const memDone = el('memDone');
  const btnMemoryManage = el('btnMemoryManage');
  const memCountEl = el('memCount');
  const swMemoryRef = el('swMemoryRef');
  const swHistoryRef = el('swHistoryRef');
  const swAutoMemory = el('swAutoMemory');
  const swTempChat = el('swTempChat');
  const tempBarEl = el('tempBar');
  const tempExitBtn = el('tempExit');
  const setInstr = el('setInstr');
  const projModelSeg = el('projModelSeg');
  const projEffortSeg = el('projEffortSeg');
  const cropModal = el('cropModal');
  const cropCanvas = el('cropCanvas');
  const cropBox = el('cropBox');
  const cropRotateBtn = el('cropRotate');
  const cropResetBtn = el('cropReset');
  const cropCancelBtn = el('cropCancel');
  const cropApplyBtn = el('cropApply');
  const cropSizeEl = el('cropSize');
  const swCalcTool = el('swCalcTool');
  const swCalcTool2 = el('swCalcTool2');
  const promptModeSeg = el('promptModeSeg');
  const promptSheet = el('promptSheet');
  const promptTextEl = el('promptText');
  const promptInfoEl = el('promptInfo');

  const ICON = {
    copy: '<svg class="ico-copy" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg><svg class="ico-check" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>',
    up: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 11v9H4v-9h3z"/><path d="M7 11l4-6a1.6 1.6 0 0 1 3 1l-.8 5H19a1.6 1.6 0 0 1 1.6 1.9l-1.1 5.4A2 2 0 0 1 17.5 20H7"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17 13V4h3v9h-3z"/><path d="M17 13l-4 6a1.6 1.6 0 0 1-3-1l.8-5H5a1.6 1.6 0 0 1-1.6-1.9l1.1-5.4A2 2 0 0 1 6.5 4H17"/></svg>',
    speak: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
    regen: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.4 5.7"/><path d="M20 4v7h-7"/></svg>',
    share: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 13v6h14v-6"/></svg>',
    branch: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="12" r="2"/><path d="M6 7v10M8 5h3a5 5 0 0 1 5 5v0"/></svg>'
  };

  function userHTML(m) {
    const imgs = (m.images || []).map((u, i) => `<img src="${esc(u)}" alt="첨부 사진 ${i + 1}">`).join('');
    const files = (m.files || []).map(f =>
      `<details class="msg-file"><summary>${esc(f.name || 'file')}${f.truncated ? ' (앞부분)' : ''}</summary><pre>${esc(f.text || '')}</pre></details>`
    ).join('');
    return `<div class="msg user" data-id="${esc(m.id)}"><div class="bubble">` +
      (m.postmortem ? '<div class="pm-tag">오답 부검</div>' : '') +
      (imgs ? `<div class="bubble-images">${imgs}</div>` : '') +
      (files ? `<div class="bubble-files">${files}</div>` : '') +
      `<div class="bubble-text">${esc(m.content || '')}</div></div></div>`;
  }

  function metaText(m) {
    const bits = [];
    const u = m.usage;
    if (u) {
      bits.push('입력 ' + fmtInt(u.prompt) + ' · 출력 ' + fmtInt(u.completion));
      if (u.cost != null) bits.push('≈ ' + fmtUsd(u.cost));
    }
    if (m.billing && m.billing.channel_id != null) bits.push('ch#' + m.billing.channel_id);
    if (m.billing && m.billing.total_cost != null) bits.push('실청구 ' + fmtUsd(m.billing.total_cost));
    return bits.join(' · ');
  }

  function actionRowHTML(m) {
    const fb = m.feedback || null;
    let h = '<div class="msg-actions">';
    if (m.content) h += `<button class="act-btn" type="button" data-copy="${esc(m.id)}" title="복사" aria-label="복사">${ICON.copy}</button>`;
    h += `<button class="act-btn${fb === 'up' ? ' on' : ''}" type="button" data-fb="up" data-fbid="${esc(m.id)}" title="좋아요" aria-label="좋아요">${ICON.up}</button>`;
    h += `<button class="act-btn${fb === 'down' ? ' on' : ''}" type="button" data-fb="down" data-fbid="${esc(m.id)}" title="싫어요" aria-label="싫어요">${ICON.down}</button>`;
    if (m.content) h += `<button class="act-btn" type="button" data-speak="${esc(m.id)}" title="읽어주기" aria-label="읽어주기">${ICON.speak}</button>`;
    h += `<button class="act-btn" type="button" data-regen="${esc(m.id)}" title="다시 생성 (길게 누르면 high·xhigh)" aria-label="다시 생성">${ICON.regen}</button>`;
    if (m.content) h += `<button class="act-btn" type="button" data-share="${esc(m.id)}" title="공유" aria-label="공유">${ICON.share}</button>`;
    h += `<button class="act-btn" type="button" data-branch="${esc(m.id)}" title="여기서 분기 (새 대화로 복제)" aria-label="여기서 분기">${ICON.branch}</button>`;
    const meta = metaText(m);
    if (meta) h += `<span class="foot-meta">${esc(meta)}</span>`;
    h += '</div>';
    return h;
  }

  function assistantHTML(m, isStreaming) {
    let body = '';
    if (m.reasoning) {
      const open = isStreaming && !m.content ? ' open' : '';
      body += `<details class="think"${open}><summary>${isStreaming && !m.content ? '생각 중…' : '생각 과정'}</summary><pre>${esc(m.reasoning)}</pre></details>`;
    }
    if (m.content) {
      body += `<div class="md">${renderMarkdown(m.content)}</div>`;
    } else if (isStreaming) {
      body += `<div class="typing"><i></i><i></i><i></i><span>${m.reasoning ? '생각 중…' : ''}</span></div>`;
    }
    if (isStreaming && m.toolBusy) body += `<div class="msg-note">계산 도구(calc)로 검산 중…</div>`;
    if (m.toolCalls && m.toolCalls.length) {
      body += `<details class="think tool"><summary>계산 검산 ${m.toolCalls.length}회</summary><pre>${esc(m.toolCalls.map(t => t.expr + ' = ' + t.result).join('\n'))}</pre></details>`;
    }
    if (m.note) body += `<div class="msg-note">${esc(m.note)}</div>`;
    if (m.postmortemId) body += `<div class="msg-note pm-saved">오답 노트에 저장됨 · <button class="link-btn pm-open-btn" type="button" data-openpm="1">오답 노트 보기</button></div>`;
    if (m.aborted) body += `<div class="msg-note">중단됨${m.content ? ' · 여기까지 받은 내용은 저장돼 있어' : ''}</div>`;
    if (m.error) {
      body += `<div class="msg-error">${esc(m.error)}${m.canRetry ? '<br><button class="retry-btn" type="button" data-retry="' + esc(m.id) + '">다시 시도</button>' : ''}</div>`;
    }
    if (m.finish === 'length' && !m.error) body += `<div class="msg-note">답변이 길이 제한에 걸려 잘렸어.</div>`;
    const foot = (!isStreaming && (m.content || m.usage || m.role === 'assistant')) ? actionRowHTML(m) : '';
    return `<div class="msg assistant" data-id="${esc(m.id)}"><div class="bubble">${body}${foot}</div></div>`;
  }

  function renderEditBar() {
    editBarEl.hidden = !editingMsgId;
  }
  function renderProjectBar() {
    const chat = getCurrentChat();
    const pid = chat ? chat.projectId : pendingProjectId;
    const p = pid ? getProject(pid) : null;
    if (!p) { projectBarEl.hidden = true; projectBarEl.innerHTML = ''; return; }
    const nf = (p.files || []).length;
    const hasInstr = !!(p.instructions || '').trim();
    const bits = [];
    if (hasInstr) bits.push('지침 적용');
    if (nf) bits.push('참고 파일 ' + nf + '개');
    if (p.defaultModel) bits.push(p.defaultModel);
    if (p.defaultEffort) bits.push(p.defaultEffort);
    const sub = bits.length ? bits.join(' · ') : '지침 · 파일 없음 (기본 전송)';
    projectBarEl.hidden = false;
    projectBarEl.innerHTML = `<span class="proj-bar-ico">▣</span><b>프로젝트 · ${esc(p.name)}</b><span class="proj-bar-sub">${esc(sub)}</span>`;
  }

  function renderAll() {
    const chat = getCurrentChat();
    const isEmpty = !chat || chat.messages.length === 0;
    welcomeEl.hidden = !isEmpty;
    if (welcomeSubEl) {
      const pid = chat ? chat.projectId : pendingProjectId;
      const p = pid ? getProject(pid) : null;
      welcomeSubEl.textContent = p ? ('프로젝트 「' + p.name + '」에서 질문을 시작해') : 'CPA 문제 사진을 올리거나 질문을 입력하세요';
    }
    if (isEmpty) {
      messagesEl.innerHTML = '';
    } else {
      const liveId = streaming && streaming.chatId === chat.id ? streaming.msgId : null;
      messagesEl.innerHTML = chat.messages.map(m =>
        m.role === 'user' ? userHTML(m) : assistantHTML(m, !!(liveId && liveId === m.id))
      ).join('');
      if (speakingId) setSpeaking(speakingId);
    }
    messagesEl.hidden = isEmpty;
    topbarEl.hidden = false;
    renderTopbar();
    renderProjectBar();
    renderEditBar();
    renderPmBar();
    updateSendBtn();
    renderChatList();
    renderPmBadge();
  }

  function renderTopbar() {
    modelNameEl.textContent = settings.model;
    effortNameEl.textContent = settings.effort;
  }

  function isNearBottom() {
    return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 140;
  }
  let stickBottom = true;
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
        if (fresh) { node.replaceWith(fresh); scrollBottom(false); }
      }
    }
    const now = Date.now();
    if (final || now - lastStreamSave > 1500) {
      lastStreamSave = now;
      saveChats();
    }
  }

  function updateSendBtn() {
    const hasText = !!inputEl.value.trim();
    const hasInput = hasText || !!(pendingImages.length || pendingFiles.length);
    if (streaming) {
      btnSend.hidden = false;
      btnSend.classList.add('streaming');
      btnSend.disabled = false;
      btnSend.title = '중단';
      btnSend.setAttribute('aria-label', '중단');
      btnMic.hidden = true;
      btnMic.classList.remove('listening');
      return;
    }
    btnSend.classList.remove('streaming');
    btnSend.title = '보내기';
    btnSend.setAttribute('aria-label', '보내기');
    // 받아쓰는 중이 아니면: 입력이 비었을 때(toast용) 마이크만, 뭔가 들어오면 전송 버튼만
    btnSend.hidden = dictating ? !hasText : !hasInput;
    btnSend.disabled = !hasInput || (imgBusy > 0);
    btnMic.hidden = !(dictating || (!hasInput && imgBusy === 0));
    btnMic.classList.toggle('listening', dictating);
    btnMic.title = dictating ? '받아쓰기 멈춤' : '받아쓰기';
    btnMic.setAttribute('aria-label', dictating ? '받아쓰기 멈춤' : '받아쓰기');
  }

  function autoGrow() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 132) + 'px';
  }

  function renderAttachments() {
    if (!pendingImages.length && !pendingFiles.length) {
      attachRow.hidden = true;
      attachRow.innerHTML = '';
      return;
    }
    attachRow.hidden = false;
    attachRow.innerHTML = pendingImages.map(p =>
      `<span class="attach-chip" data-att="${esc(p.id)}"><img src="${esc(p.url)}" alt="첨부 사진"><button type="button" data-rmatt="${esc(p.id)}" aria-label="사진 빼기">✕</button></span>`
    ).join('') + (imgBusy > 0 ? '<span class="attach-chip busy"></span>' : '') +
      pendingFiles.map(f =>
        `<span class="attach-chip file" data-att="${esc(f.id)}" title="${esc(f.name)}"><span class="file-ico">▤</span><span class="file-name">${esc(f.name)}</span><button type="button" data-rmfile="${esc(f.id)}" aria-label="파일 빼기">✕</button></span>`
      ).join('');
  }

  /* ───────────────────────── 드로어 · 프로젝트 렌더 ───────────────────────── */
  let drawerProjectId = null;
  let drawerSearch = '';

  function sortedChats(list) {
    return list.slice().sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
  }
  function chatMatches(c, term) {
    if (!term) return true;
    if (String(c.title || '').toLowerCase().indexOf(term) !== -1) return true;
    for (const m of c.messages) {
      if (String(m.content || '').toLowerCase().indexOf(term) !== -1) return true;
      if (Array.isArray(m.files)) for (const f of m.files) if (String(f.name || '').toLowerCase().indexOf(term) !== -1 || String(f.text || '').toLowerCase().indexOf(term) !== -1) return true;
    }
    return false;
  }

  function renderDrawer() {
    const proj = drawerProjectId ? getProject(drawerProjectId) : null;
    if (drawerProjectId && !proj) drawerProjectId = null;
    const inProj = !!proj;
    drawerTitleEl.textContent = inProj ? '프로젝트' : '대화';
    drawerProjectsEl.hidden = inProj;
    projectViewEl.hidden = !inProj;
    drawerNew.hidden = inProj;
    if (inProj) {
      const nf = (proj.files || []).length;
      const hasInstr = !!(proj.instructions || '').trim();
      projectViewNameEl.textContent = proj.name;
      const pbits = [hasInstr ? '지침 ' + proj.instructions.trim().length + '자' : '지침 없음(기본 전송)', '참고 파일 ' + nf + '개'];
      if (proj.defaultModel) pbits.push(proj.defaultModel);
      if (proj.defaultEffort) pbits.push(proj.defaultEffort);
      projectSubEl.textContent = pbits.join(' · ');
    } else {
      projectListEl.innerHTML = projects.length ? projects.map(p => {
        const n = chats.filter(c => !c.temp && c.projectId === p.id).length;
        return `<button class="project-item" type="button" data-openproj="${esc(p.id)}"><span class="proj-ico">▣</span><span class="proj-name">${esc(p.name)}</span><span class="proj-count">${n}개</span></button>`;
      }).join('') : '<div class="chat-list-empty">프로젝트가 없어</div>';
    }
    renderChatList();
  }

  function renderChatList() {
    const term = drawerSearch.trim().toLowerCase();
    const scoped = chats.filter(c => !c.temp && (drawerProjectId ? c.projectId === drawerProjectId : true));
    const list = sortedChats(scoped).filter(c => chatMatches(c, term));
    if (!list.length) {
      chatListEl.innerHTML = '<div class="chat-list-empty">' + (term ? '검색 결과가 없어' : (drawerProjectId ? '이 프로젝트에 아직 대화가 없어' : '아직 대화가 없어')) + '</div>';
      return;
    }
    chatListEl.innerHTML = list.map(c => {
      const p = !drawerProjectId && c.projectId ? getProject(c.projectId) : null;
      return `<div class="chat-item${c.id === currentId ? ' active' : ''}" data-cid="${esc(c.id)}">` +
        (c.pinned ? '<span class="pin-mark" title="상단 고정">고정</span>' : '') +
        `<button class="chat-item-open" type="button" data-chat="${esc(c.id)}">` +
        (p ? `<span class="chat-proj-tag">${esc(p.name)}</span>` : '') + esc(c.title || '새 대화') + '</button>' +
        `<button class="chat-item-more" type="button" data-morechat="${esc(c.id)}" aria-label="대화 메뉴">⋯</button></div>`;
    }).join('');
  }

  function renderModelSheet() {
    modelListEl.innerHTML = MODELS.map(m =>
      `<button class="opt${m.id === settings.model ? ' active' : ''}" type="button" data-model="${esc(m.id)}">` +
      `<span><b>${esc(m.id)}</b></span><span>${esc(m.hint)}</span>${m.id === settings.model ? '<span class="check">✓</span>' : ''}</button>`
    ).join('') + (MODELS.some(m => m.id === settings.model) ? '' :
      `<button class="opt active" type="button" disabled><span><b>${esc(settings.model)}</b></span><span>직접 설정</span><span class="check">✓</span></button>`);
    effortSeg.innerHTML = EFFORTS.map(e =>
      `<button type="button" data-effort="${e}" class="${e === settings.effort ? 'active' : ''}">${e}</button>`
    ).join('');
    renderSettingsSegs();
  }

  function renderSettingsSegs() {
    if (settingsModelSeg) settingsModelSeg.innerHTML = MODELS.map(m =>
      `<button type="button" data-sm="${esc(m.id)}" class="${m.id === settings.model ? 'active' : ''}">${esc(m.id === 'gpt-6.3-astra' ? 'astra' : (m.id === 'gpt-6.2-sol' ? 'sol' : m.id))}</button>`
    ).join('') + (MODELS.some(m => m.id === settings.model) ? '' : `<button type="button" class="active" disabled>${esc(settings.model)}</button>`);
    if (settingsEffortSeg) settingsEffortSeg.innerHTML = EFFORTS.map(e =>
      `<button type="button" data-se="${e}" class="${e === settings.effort ? 'active' : ''}">${e}</button>`
    ).join('');
  }

  let editingMemId = null;
  function renderMemoryUI() {
    if (swMemoryRef) swMemoryRef.setAttribute('aria-checked', settings.memoryRef ? 'true' : 'false');
    if (swHistoryRef) swHistoryRef.setAttribute('aria-checked', settings.historyRef ? 'true' : 'false');
    if (swAutoMemory) swAutoMemory.setAttribute('aria-checked', settings.autoMemory ? 'true' : 'false');
    if (swCalcTool) swCalcTool.setAttribute('aria-checked', settings.calcTool ? 'true' : 'false');
    if (swCalcTool2) swCalcTool2.setAttribute('aria-checked', settings.calcTool ? 'true' : 'false');
    if (memCountEl) memCountEl.textContent = String(memories.length);
  }
  function renderMemList() {
    if (!memListEl) return;
    if (!memories.length) { memListEl.innerHTML = '<div class="chat-list-empty">저장된 메모리가 없어</div>'; return; }
    memListEl.innerHTML = memories.slice().reverse().map(m => {
      if (editingMemId === m.id) {
        return `<div class="mem-item editing" data-mid="${esc(m.id)}"><input type="text" class="mem-edit-input" maxlength="300" value="${esc(m.text)}"><div class="mem-btns"><button type="button" class="btn small" data-memsave="${esc(m.id)}">저장</button><button type="button" class="btn small" data-memcancel="${esc(m.id)}">취소</button></div></div>`;
      }
      return `<div class="mem-item" data-mid="${esc(m.id)}"><div class="mem-text">${esc(m.text)}</div><div class="mem-btns"><button type="button" class="btn small" data-memedit="${esc(m.id)}">수정</button><button type="button" class="btn small" data-memdel="${esc(m.id)}">삭제</button></div></div>`;
    }).join('');
  }

  function renderThemeUI() {
    if (!themeSeg) return;
    themeSeg.querySelectorAll('button[data-theme]').forEach(b => b.classList.toggle('active', b.dataset.theme === settings.theme));
  }

  // v1.3.5 프롬프트 모드(강사 기본 / 쌩) + 강사 프롬프트 원문 미리보기
  function promptModeLabel(mode) { return mode === 'raw' ? '쌩(없음)' : '강사(기본)'; }
  function renderPromptModeUI() {
    if (promptModeSeg) promptModeSeg.querySelectorAll('button[data-promptmode]').forEach(b => b.classList.toggle('active', b.dataset.promptmode === settings.promptMode));
    const hint = el('promptModeHint');
    if (hint) {
      hint.textContent = settings.promptMode === 'raw'
        ? '쌩(없음): 강사 프롬프트 없이 보내요. 맞춤형 지침·프로젝트 지침·메모리는 직접 넣었을 때만 붙어요.'
        : '강사(기본): CPA 2차 전문 강사 통합 프롬프트 22개 항목 원문(' + INSTRUCTOR_PROMPT.length.toLocaleString('en-US') + '자)을 매 요청에 system으로 보내요.';
    }
  }
  function renderPromptSheet() {
    if (promptTextEl) promptTextEl.textContent = INSTRUCTOR_PROMPT;
    if (promptInfoEl) promptInfoEl.textContent = 'CPA 2차 시험 전문 AI 강사 통합 프롬프트 · 22개 항목 · ' + INSTRUCTOR_PROMPT.length.toLocaleString('en-US') + '자 · 앱에 내장된 원문 그대로(수정 불가) · 지금 모드: ' + promptModeLabel(settings.promptMode);
  }

  /* ── 오답 부검 노트 UI (v1.4.0) ── */
  let pmMode = false;        // 다음 전송을 오답 부검으로 보낼지
  let pmFilter = '전체';
  let pmEditId = null;       // 수정 중인 기록 id
  let pmEditCause = '';      // 수정 중인 기록의 원인
  let pmEditLine = '';       // 수정 중 입력값 (원인 칩을 눌러 다시 그릴 때도 안 날아가게)
  let pmEditReason = '';
  let pmManualCause = '보류';
  let pmManualOpen = false;

  function renderPmBar() {
    const bar = el('pmBar');
    if (bar) bar.hidden = !pmMode;
    const composer = el('composer');
    if (composer) composer.classList.toggle('pm-on', !!pmMode);
  }
  function renderPmBadge() {
    const b = el('pmBadge');
    if (b) b.textContent = String(postmortems.length);
  }
  function activatePmMode() {
    pmMode = true;
    renderPmBar();
    updateSendBtn();
    toast('오답 부검 모드 · 틀린 풀이 사진을 넣고 보내면 처음 틀린 줄 + 원인 1개만 판정해', 2200);
  }
  function exitPmMode() { pmMode = false; renderPmBar(); updateSendBtn(); }

  function pmDate(ts) {
    try { const d = new Date(ts); return (d.getMonth() + 1) + '/' + d.getDate(); } catch (e) { return ''; }
  }
  function pmStatusLabel(r) {
    if (r.status === 'graduated') return '졸업';
    if (r.status === 'passed') return '1차 맞힘 · 한 번 더 맞히면 졸업';
    return num(r.misses) ? '또 틀림 ' + num(r.misses) + '회' : '복습 전';
  }
  function renderPmSummary() {
    const s = el('pmSummary'); if (!s) return;
    const open = postmortems.filter(r => r.status === 'open').length;
    const passed = postmortems.filter(r => r.status === 'passed').length;
    const grad = postmortems.filter(r => r.status === 'graduated').length;
    s.textContent = '기록 ' + postmortems.length + ' · 복습 전 ' + open + ' · 1차 맞힘 ' + passed + ' · 졸업 ' + grad;
  }
  function renderPmFilter() {
    const box = el('pmFilter'); if (!box) return;
    const counts = { '전체': postmortems.length };
    PM_CAUSES.forEach(c => { counts[c] = postmortems.filter(r => r.cause === c).length; });
    box.innerHTML = ['전체'].concat(PM_CAUSES).map(c =>
      `<button type="button" class="chip${pmFilter === c ? ' active' : ''}" data-pmfilter="${esc(c)}">${esc(c)} ${counts[c] || 0}</button>`).join('');
  }
  function renderPmManualCauses() {
    const box = el('pmManualCauses'); if (!box) return;
    box.innerHTML = PM_CAUSES.map(c => `<button type="button" class="chip${pmManualCause === c ? ' active' : ''}" data-pmcause="${esc(c)}">${esc(c)}</button>`).join('');
  }
  function renderPmList() {
    const box = el('pmList'); if (!box) return;
    const all = postmortems.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const list = pmFilter === '전체' ? all : all.filter(r => r.cause === pmFilter);
    if (!list.length) {
      box.innerHTML = '<div class="chat-list-empty">' + (postmortems.length ? '이 원인의 기록이 없어' : '아직 기록이 없어 · 위에서 풀이 사진을 넣어 보내거나 직접 기록해') + '</div>';
      return;
    }
    box.innerHTML = list.map(r => {
      if (pmEditId === r.id) {
        return `<div class="pm-item editing" data-pmid="${esc(r.id)}">` +
          `<div class="field"><label>처음 틀린 줄</label><input type="text" class="pm-edit-line" maxlength="160" value="${esc(pmEditLine)}"></div>` +
          `<div class="field"><label>이유 (선택)</label><input type="text" class="pm-edit-reason" maxlength="200" value="${esc(pmEditReason)}"></div>` +
          `<div class="field"><label>원인 1개</label><div class="chip-wrap pm-edit-causes">${PM_CAUSES.map(c => `<button type="button" class="chip${pmEditCause === c ? ' active' : ''}" data-pmeditcause="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>` +
          `<div class="pm-btns"><button type="button" class="btn small" data-pmsave="${esc(r.id)}">저장</button><button type="button" class="btn small" data-pmeditcancel="${esc(r.id)}">취소</button></div></div>`;
      }
      const cc = PM_CAUSE_CLASS[r.cause] || 'hold';
      const done = r.status === 'graduated';
      return `<div class="pm-item${done ? ' graduated' : ''}" data-pmid="${esc(r.id)}">` +
        `<div class="pm-item-top"><span class="pm-cause c-${cc}">${esc(r.cause)}</span><span class="pm-date">${esc(pmDate(r.ts))}</span><span class="pm-status">${esc(pmStatusLabel(r))}</span></div>` +
        `<div class="pm-line">${esc(r.wrongLine)}</div>` +
        (r.reason ? `<div class="pm-reason">${esc(r.reason)}</div>` : '') +
        `<div class="pm-btns">` +
        (done ? '' : `<button type="button" class="btn small pm-hit" data-pmhit="${esc(r.id)}">맞힘 ✓</button><button type="button" class="btn small pm-miss" data-pmmiss="${esc(r.id)}">또 틀림 ✗</button>`) +
        `<button type="button" class="btn small" data-pmedit="${esc(r.id)}">수정</button>` +
        `<button type="button" class="btn small" data-pmdel="${esc(r.id)}">삭제</button>` +
        `</div></div>`;
    }).join('');
  }
  function renderPmSheet() {
    renderPmSummary(); renderPmFilter(); renderPmManualCauses(); renderPmList();
    const man = el('pmManual'); if (man) man.hidden = !pmManualOpen;
    const line = el('pmManualLine'); if (line && !pmManualOpen) line.value = '';
    const rsn = el('pmManualReason'); if (rsn && !pmManualOpen) rsn.value = '';
  }
  function openPmSheet() {
    pmEditId = null; pmManualOpen = false; pmFilter = '전체';
    renderPmSheet();
    openSheet('postmortem');
  }
  function pmReview(id, hit) {
    const r = postmortems.find(x => x.id === id); if (!r) return;
    r.lastReviewAt = Date.now();
    if (hit) {
      r.hits = num(r.hits) + 1;
      r.status = r.status === 'passed' ? 'graduated' : 'passed';
      toast(r.status === 'graduated' ? '졸업! 이제 이 유형은 안 틀려' : '1차 맞힘 · 한 번 더 맞히면 졸업', 1500);
    } else {
      r.misses = num(r.misses) + 1; r.hits = 0; r.status = 'open';
      toast('또 틀림 기록 · 다음에 다시 봐', 1500);
    }
    savePostmortems(); renderPmSheet(); renderPmBadge();
  }
  function pmDelete(id) {
    const r = postmortems.find(x => x.id === id); if (!r) return;
    if (!confirm('이 오답 기록을 삭제할까? 되돌릴 수 없어.')) return;
    postmortems = postmortems.filter(x => x.id !== id);
    savePostmortems(); renderPmSheet(); renderPmBadge(); toast('삭제했어', 1200);
  }

  // 설정 시트의 API 키 안내: UnoRouter로 바꾼 뒤 키가 비어 있으면 안내 + 이전 APIMaster 키 복원 버튼
  function renderKeyHint() {
    const hint = el('keyHint');
    const restore = el('btnRestorePrevKey');
    if (hint) {
      const hasKey = !!(settings.apiKey && String(settings.apiKey).trim());
      if (!hasKey) {
        hint.hidden = false;
        hint.textContent = isUnoRouterBase()
          ? 'UnoRouter 키를 붙여넣어 줘 (unorouter.com → API 키). 이전 APIMaster 키는 백업해 뒀어 — 아래 복원 버튼으로 되돌릴 수 있어.'
          : 'API 키를 붙여넣어 줘.';
      } else {
        hint.hidden = true;
        hint.textContent = '';
      }
    }
    if (restore) {
      if (settings.apiKeyPrev) {
        restore.hidden = false;
        restore.textContent = '이전 APIMaster 키 복원 (' + (settings.apiKeyPrevBase || LEGACY_BASE) + ')';
      } else {
        restore.hidden = true;
      }
    }
  }
  function applyTheme() {
    const t = settings.theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    const m = el('metaTheme');
    if (m) m.setAttribute('content', t === 'light' ? '#ffffff' : '#000000');
    renderThemeUI();
  }

  function updateHeader() { renderTopbar(); }

  /* ───────────────────────── 시트 · 드로어 · 프로젝트 ───────────────────────── */
  // 안드로이드 뒤로가기로 드로어·시트를 닫기 위한 히스토리 상태
  let activeOverlay = null;   // 'drawer' | 'model' | 'settings' | 'attach' | 'chatmenu' | 'project' | 'usermenu' | 'regen'
  let overlayPushed = false;
  function overlayShown(name) {
    if (activeOverlay === name) return;
    const had = !!activeOverlay;
    activeOverlay = name;
    try {
      if (!had) { history.pushState({ cpaOverlay: name }, ''); overlayPushed = true; }
      else { history.replaceState({ cpaOverlay: name }, ''); }
    } catch (e) { overlayPushed = false; }
  }
  function overlayHidden(name) {
    if (activeOverlay !== name) return;
    activeOverlay = null;
    const back = overlayPushed && history.state && history.state.cpaOverlay;
    overlayPushed = false;
    if (back) { try { history.back(); } catch (e) { /* ignore */ } }
  }
  function hideOverlay(name) {
    if (name === 'drawer') drawerEl.hidden = true;
    else if (name === 'model') modelSheet.hidden = true;
    else if (name === 'attach') attachSheet.hidden = true;
    else if (name === 'chatmenu') chatMenuSheet.hidden = true;
    else if (name === 'project') projectSheet.hidden = true;
    else if (name === 'usermenu') userSheet.hidden = true;
    else if (name === 'regen') regenSheet.hidden = true;
    else if (name === 'memory') memorySheet.hidden = true;
    else if (name === 'prompt') promptSheet.hidden = true;
    else if (name === 'postmortem') { const s = el('postmortemSheet'); if (s) s.hidden = true; }
    else if (name === 'settings') { settingsSheet.hidden = true; memorySheet.hidden = true; promptSheet.hidden = true; persistPendingNow(); }
  }
  function openSheet(name) {
    if (name === 'model') { renderModelSheet(); renderMemoryUI(); modelSheet.hidden = false; }
    else if (name === 'settings') {
      setKey.value = settings.apiKey || '';
      setKey.type = 'password';
      el('btnShowKey').textContent = '보기';
      setBase.value = settings.baseUrl || DEFAULT_BASE;
      renderKeyHint();
      if (setInstr) setInstr.value = settings.customInstructions || '';
      renderThemeUI();
      renderSettingsSegs();
      renderMemoryUI();
      renderPromptModeUI();
      settingsSheet.hidden = false;
    } else if (name === 'attach') attachSheet.hidden = false;
    else if (name === 'chatmenu') chatMenuSheet.hidden = false;
    else if (name === 'project') projectSheet.hidden = false;
    else if (name === 'usermenu') userSheet.hidden = false;
    else if (name === 'regen') regenSheet.hidden = false;
    else if (name === 'memory') { renderMemoryUI(); renderMemList(); memorySheet.hidden = false; return; } // 설정 시트 위에 겹쳐 열고 히스토리 상태는 설정 그대로 둔다
    else if (name === 'prompt') { renderPromptSheet(); promptSheet.hidden = false; return; } // 설정 시트 위에 겹쳐 연다
    else if (name === 'postmortem') { renderPmSheet(); const s = el('postmortemSheet'); if (s) s.hidden = false; }
    overlayShown(name);
  }
  function closeSheet(name) {
    hideOverlay(name);
    overlayHidden(name);
  }
  function openDrawer() {
    // 드로어를 새로 열면 항상 대화·프로젝트 목록부터 보여준다
    drawerProjectId = null;
    drawerSearch = '';
    if (drawerSearchEl) drawerSearchEl.value = '';
    renderTempUI();
    renderDrawer();
    drawerEl.hidden = false;
    overlayShown('drawer');
  }
  function closeDrawer() { drawerEl.hidden = true; overlayHidden('drawer'); }

  /* ── 임시 채팅 (저장 안 함 · 메모리 미사용) ── */
  function renderTempUI() {
    if (swTempChat) swTempChat.setAttribute('aria-checked', tempMode ? 'true' : 'false');
    if (tempBarEl) tempBarEl.hidden = !tempMode;
  }
  function discardTempChats() {
    tempMode = false;
    if (chats.some(c => c.temp)) {
      chats = chats.filter(c => !c.temp);
      if (currentId && !chats.some(c => c.id === currentId)) currentId = chats.length ? sortedChats(chats)[0].id : null;
      try { if (currentId) localStorage.setItem(LS_CURRENT, currentId); else localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
    }
    renderTempUI();
  }
  function setTempMode(on) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); renderTempUI(); return; }
    if (pmMode) exitPmMode();
    if (on) {
      if (tempMode) { closeDrawer(); return; }
      tempMode = true;
      stopDictation(true);
      if (editingMsgId) cancelEdit();
      currentId = null;
      try { localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
      setPendingProject(null);
      closeDrawer();
      renderTempUI();
      renderAll();
      inputEl.focus();
      toast('임시 채팅 시작 · 저장되지 않고 메모리도 쓰지 않아', 2200);
    } else {
      discardTempChats();
      closeDrawer();
      renderAll();
      toast('일반 채팅으로 · 임시 대화는 지웠어', 1800);
    }
  }

  /* ── 대화 ⋯ 메뉴 ── */
  let chatMenuId = null;
  let tempMode = false;   // 임시 채팅: 저장 안 함 · 메모리 미사용 (세션 동안만)
  function openChatMenu(id) {
    const c = chats.find(x => x.id === id);
    if (!c) return;
    chatMenuId = id;
    drawerEl.hidden = true;
    chatRenameInput.value = c.title || '';
    chatPinBtn.textContent = c.pinned ? '상단 고정 해제' : '상단 고정';
    chatProjectChips.innerHTML = `<button class="chip${!c.projectId ? ' active' : ''}" type="button" data-setproj="">없음</button>` +
      projects.map(p => `<button class="chip${c.projectId === p.id ? ' active' : ''}" type="button" data-setproj="${esc(p.id)}">${esc(p.name)}</button>`).join('');
    openSheet('chatmenu');
  }

  /* ── 프로젝트 시트 ── */
  let editingProjectId = null;
  let projDraftFiles = [];
  let projDefaultModel = '';
  let projDefaultEffort = '';
  function renderProjModelSegs() {
    if (projModelSeg) projModelSeg.innerHTML = [['', '기본값 따름']].concat(MODELS.map(m => [m.id, m.id])).map(pair =>
      `<button type="button" data-pm="${esc(pair[0])}" class="${(projDefaultModel || '') === pair[0] ? 'active' : ''}">${esc(pair[1])}</button>`).join('');
    if (projEffortSeg) projEffortSeg.innerHTML = [['', '기본값 따름']].concat(EFFORTS.map(e => [e, e])).map(pair =>
      `<button type="button" data-pe="${esc(pair[0])}" class="${(projDefaultEffort || '') === pair[0] ? 'active' : ''}">${esc(pair[1])}</button>`).join('');
  }
  function renderProjFiles() {
    projFilesEl.innerHTML = projDraftFiles.length ? projDraftFiles.map(f =>
      `<span class="attach-chip file" data-pfid="${esc(f.id)}" title="${esc(f.name)}"><span class="file-ico">▤</span><span class="file-name">${esc(f.name)}</span><button type="button" data-rmpf="${esc(f.id)}" aria-label="파일 빼기">✕</button></span>`
    ).join('') : '<span class="field-hint">참고 파일 없음</span>';
  }
  function openProjectSheet(id) {
    const p = id ? getProject(id) : null;
    editingProjectId = p ? p.id : null;
    projectSheetTitle.textContent = p ? '프로젝트 편집' : '새 프로젝트';
    projName.value = p ? p.name : '';
    projInstr.value = p ? (p.instructions || '') : '';
    projDraftFiles = p ? (p.files || []).map(f => Object.assign({}, f)) : [];
    projDefaultModel = p ? (p.defaultModel || '') : '';
    projDefaultEffort = p ? (p.defaultEffort || '') : '';
    renderProjFiles();
    renderProjModelSegs();
    projDelete.hidden = !p;
    drawerEl.hidden = true;
    openSheet('project');
  }
  async function addProjectFiles(fileList) {
    for (const f of fileList) {
      if (projDraftFiles.length >= MAX_PROJECT_FILES) { toast('참고 파일은 최대 ' + MAX_PROJECT_FILES + '개까지', 2000); break; }
      const name = f.name || 'file.txt';
      const textLike = /^text\//.test(f.type || '') || /\.(txt|md|markdown|csv|tsv|json|jsonl|log|ya?ml|xml|html?|css|js|ts|py|sql|ini|cfg)$/i.test(name);
      const blocked = /\.(pdf|docx?|xlsx?|pptx?|hwp|hwpx|zip|rar|7z|apk|mp4|mov|mp3|wav|exe|png|jpe?g|gif|webp)$/i.test(name);
      if (!textLike || blocked) { toast('참고 파일은 텍스트(txt·md·csv·json)만 넣을 수 있어: ' + name, 2400); continue; }
      if (f.size > 2 * 1024 * 1024) { toast('파일이 너무 커: ' + name + ' (최대 2MB)', 2200); continue; }
      try {
        let text = await f.text();
        let truncated = false;
        if (text.length > MAX_PROJECT_FILE_CHARS) { text = text.slice(0, MAX_PROJECT_FILE_CHARS); truncated = true; }
        const used = projDraftFiles.reduce((n, x) => n + (x.size || 0), 0);
        if (used + text.length > MAX_CONTEXT_CHARS) { text = text.slice(0, Math.max(0, MAX_CONTEXT_CHARS - used)); truncated = true; }
        if (!text.trim()) { toast('빈 파일이야: ' + name, 1800); continue; }
        const id = uid();
        await idbPut(PROJECT_FILE_STORE, id, { id: id, name: name, text: text, size: text.length, createdAt: Date.now() });
        projDraftFiles.push({ id: id, name: name, size: text.length, truncated: truncated });
        if (truncated) toast('파일이 길어서 앞부분만 저장했어: ' + name, 2200);
      } catch (e) { toast('파일을 읽지 못했어: ' + name, 2000); }
    }
    renderProjFiles();
  }
  function saveProjectSheet() {
    const name = projName.value.trim().slice(0, 40) || '새 프로젝트';
    const instructions = projInstr.value.trim();
    let p;
    if (editingProjectId) {
      p = getProject(editingProjectId);
      if (!p) return;
      p.name = name; p.instructions = instructions; p.files = projDraftFiles.slice();
      p.defaultModel = projDefaultModel || null; p.defaultEffort = projDefaultEffort || null;
      p.updatedAt = Date.now();
    } else {
      p = { id: uid(), name: name, instructions: instructions, files: projDraftFiles.slice(), defaultModel: projDefaultModel || null, defaultEffort: projDefaultEffort || null, createdAt: Date.now(), updatedAt: Date.now() };
      projects.push(p);
    }
    saveProjects();
    drawerProjectId = p.id;
    closeSheet('project');
    drawerEl.hidden = false;
    renderDrawer();
    renderAll();
    toast(editingProjectId ? '프로젝트를 저장했어' : '프로젝트 「' + p.name + '」을 만들었어', 1700);
    editingProjectId = null;
  }
  function deleteProject(id) {
    const i = projects.findIndex(p => p.id === id);
    if (i < 0) return;
    if (!confirm('프로젝트 「' + projects[i].name + '」을 삭제할까? 대화는 남고 프로젝트 소속·지침·참고 파일만 지워져.')) return;
    const p = projects.splice(i, 1)[0];
    for (const f of (p.files || [])) idbDel(PROJECT_FILE_STORE, f.id);
    for (const c of chats) if (c.projectId === id) c.projectId = null;
    if (pendingProjectId === id) setPendingProject(null);
    if (drawerProjectId === id) drawerProjectId = null;
    saveProjects(); saveChats();
    renderAll();
    renderDrawer();
    toast('프로젝트를 삭제했어', 1400);
  }
  function openProjectView(id) {
    if (!getProject(id)) return;
    drawerProjectId = id;
    drawerSearch = '';
    if (drawerSearchEl) drawerSearchEl.value = '';
    renderDrawer();
  }
  function closeProjectView() {
    drawerProjectId = null;
    drawerSearch = '';
    if (drawerSearchEl) drawerSearchEl.value = '';
    renderDrawer();
  }

  /* ── 사진 자르기 · 회전 모달 ── */
  let cropIdx = -1;
  let cropImg = null;
  let cropRot = 0;
  let cropRect = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
  let cropRotCanvas = null;
  let cropDrag = null;
  let cropHistoryPushed = false;
  function openCrop(index) {
    const p = pendingImages[index];
    if (!p) return;
    cropIdx = index;
    cropRot = 0;
    cropRect = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
    const img = new Image();
    img.onload = () => {
      cropImg = img; cropModal.hidden = false;
      // 안드로이드 뒤로가기로 모달만 닫히도록 히스토리 상태를 하나 쌓는다
      try { history.pushState({ cpaCrop: 1 }, ''); cropHistoryPushed = true; } catch (e) { cropHistoryPushed = false; }
      drawCrop();
    };
    img.onerror = () => toast('사진을 열지 못했어', 1800);
    img.src = p.url;
  }
  function closeCrop(fromPop) {
    const wasOpen = !cropModal.hidden;
    cropModal.hidden = true; cropIdx = -1; cropImg = null; cropRotCanvas = null; cropDrag = null;
    if (!wasOpen) { cropHistoryPushed = false; return; }
    if (cropHistoryPushed && !fromPop && history.state && history.state.cpaCrop) {
      cropHistoryPushed = false;
      try { history.back(); } catch (e) { /* ignore */ }
    } else {
      cropHistoryPushed = false;
    }
  }
  function drawCrop() {
    if (!cropImg) return;
    const w0 = cropImg.naturalWidth, h0 = cropImg.naturalHeight;
    const W = (cropRot % 2 === 1) ? h0 : w0, H = (cropRot % 2 === 1) ? w0 : h0;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(cropRot * Math.PI / 2); ctx.drawImage(cropImg, -w0 / 2, -h0 / 2); ctx.restore();
    cropRotCanvas = c;
    cropCanvas.width = W; cropCanvas.height = H;
    cropCanvas.getContext('2d').drawImage(c, 0, 0);
    updateCropBox();
  }
  function updateCropBox() {
    if (!cropBox || !cropCanvas) return;
    cropBox.style.left = (cropRect.x * 100) + '%';
    cropBox.style.top = (cropRect.y * 100) + '%';
    cropBox.style.width = (cropRect.w * 100) + '%';
    cropBox.style.height = (cropRect.h * 100) + '%';
    if (cropSizeEl) cropSizeEl.textContent = Math.round(cropRect.w * cropCanvas.width) + ' × ' + Math.round(cropRect.h * cropCanvas.height) + ' px · 드래그로 조정';
  }
  function applyCrop() {
    if (!cropRotCanvas || cropIdx < 0) return;
    const W = cropRotCanvas.width, H = cropRotCanvas.height;
    const sx = Math.max(0, Math.round(cropRect.x * W)), sy = Math.max(0, Math.round(cropRect.y * H));
    const sw = Math.max(1, Math.min(W - sx, Math.round(cropRect.w * W))), sh = Math.max(1, Math.min(H - sy, Math.round(cropRect.h * H)));
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(sw, sh));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(sw * scale)); out.height = Math.max(1, Math.round(sh * scale));
    const octx = out.getContext('2d');
    octx.fillStyle = '#ffffff'; octx.fillRect(0, 0, out.width, out.height);
    octx.drawImage(cropRotCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
    const url = out.toDataURL('image/jpeg', IMAGE_QUALITY);
    const cur = pendingImages[cropIdx];
    if (cur) {
      pendingImages[cropIdx] = { id: cur.id, url: url, width: out.width, height: out.height };
      renderAttachments(); persistPendingNow(); updateSendBtn();
      toast('사진을 잘라서 적용했어 · ' + out.width + '×' + out.height, 1700);
    }
    closeCrop();
  }
  function bindCrop() {
    if (!cropBox) return;
    cropBox.addEventListener('pointerdown', (e) => {
      if (!cropRotCanvas) return;
      e.preventDefault();
      const handle = e.target.closest('[data-h]');
      const r = cropCanvas.getBoundingClientRect();
      cropDrag = { mode: handle ? handle.dataset.h : 'move', sx: e.clientX, sy: e.clientY, start: Object.assign({}, cropRect), W: r.width || 1, H: r.height || 1 };
      try { cropBox.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
    });
    cropBox.addEventListener('pointermove', (e) => {
      if (!cropDrag) return;
      const dx = (e.clientX - cropDrag.sx) / cropDrag.W, dy = (e.clientY - cropDrag.sy) / cropDrag.H;
      const s = cropDrag.start; const MIN = 0.06;
      let r;
      if (cropDrag.mode === 'move') {
        r = { x: Math.min(1 - s.w, Math.max(0, s.x + dx)), y: Math.min(1 - s.h, Math.max(0, s.y + dy)), w: s.w, h: s.h };
      } else {
        let x1 = s.x, y1 = s.y, x2 = s.x + s.w, y2 = s.y + s.h;
        if (cropDrag.mode.indexOf('w') !== -1) x1 = Math.min(x2 - MIN, Math.max(0, s.x + dx));
        if (cropDrag.mode.indexOf('e') !== -1) x2 = Math.max(x1 + MIN, Math.min(1, s.x + s.w + dx));
        if (cropDrag.mode.indexOf('n') !== -1) y1 = Math.min(y2 - MIN, Math.max(0, s.y + dy));
        if (cropDrag.mode.indexOf('s') !== -1) y2 = Math.max(y1 + MIN, Math.min(1, s.y + s.h + dy));
        r = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      }
      cropRect = r;
      updateCropBox();
    });
    const end = (e) => {
      if (!cropDrag) return;
      cropDrag = null;
      try { cropBox.releasePointerCapture(e.pointerId); } catch (x) { /* ignore */ }
    };
    cropBox.addEventListener('pointerup', end);
    cropBox.addEventListener('pointercancel', end);
    cropRotateBtn.addEventListener('click', () => { if (!cropImg) return; cropRot = (cropRot + 1) % 4; cropRect = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 }; drawCrop(); });
    cropResetBtn.addEventListener('click', () => { if (!cropImg) return; cropRot = 0; cropRect = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 }; drawCrop(); });
    cropCancelBtn.addEventListener('click', () => closeCrop(false));
    cropApplyBtn.addEventListener('click', applyCrop);
  }

  /* ── 내 메시지 길게 누르기 메뉴 · 수정 후 다시 보내기 ── */
  let userMenuMsgId = null;
  function findMsg(id) { const c = getCurrentChat(); return c ? (c.messages.find(m => m.id === id) || null) : null; }
  function openUserMenu(id) {
    const m = findMsg(id);
    if (!m || m.role !== 'user') return;
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    userMenuMsgId = id;
    openSheet('usermenu');
  }
  async function startEditMessage(id) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const chat = getCurrentChat();
    if (!chat) return;
    const m = chat.messages.find(x => x.id === id);
    if (!m || m.role !== 'user') return;
    closeSheet('usermenu');
    stopDictation(true);
    if (m.imgCount && !(m.images && m.images.length)) {
      const arr = await idbGet(SENT_IMG_STORE, m.id);
      if (Array.isArray(arr)) m.images = arr;
    }
    editingMsgId = id;
    inputEl.value = m.content || '';
    autoGrow();
    pendingImages = (m.images || []).map(url => ({ id: uid(), url: url, width: 0, height: 0 }));
    pendingFiles = (m.files || []).map(f => Object.assign({}, f));
    renderAttachments();
    renderEditBar();
    updateSendBtn();
    persistPendingNow();
    saveDraft(inputEl.value);
    inputEl.focus();
  }
  function cancelEdit() {
    editingMsgId = null;
    inputEl.value = '';
    autoGrow();
    pendingImages = [];
    pendingFiles = [];
    renderAttachments();
    renderEditBar();
    updateSendBtn();
    persistPendingNow();
    saveDraft('');
  }

  /* ── 받아쓰기 (Web Speech API) ── */
  let dictating = false;
  let recog = null;
  let dictBase = '';
  let dictFinal = '';
  function getSR() { return window.SpeechRecognition || window.webkitSpeechRecognition || null; }
  function stopDictation(keepText) {
    if (recog) { try { recog.onresult = null; recog.onend = null; recog.onerror = null; recog.stop(); } catch (e) { /* ignore */ } recog = null; }
    const was = dictating;
    dictating = false;
    updateSendBtn();
    if (was && keepText !== false) saveDraft(inputEl.value);
  }
  function toggleDictation() {
    if (dictating) { stopDictation(true); return; }
    if (streaming) return;
    const SR = getSR();
    if (!SR) { toast('이 브라우저는 받아쓰기를 지원하지 않아. 크롬에서 써줘', 2400); return; }
    try {
      recog = new SR();
      recog.lang = 'ko-KR';
      recog.continuous = true;
      recog.interimResults = true;
      recog.maxAlternatives = 1;
      dictBase = inputEl.value || '';
      dictFinal = '';
      recog.onresult = (ev) => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          const t = (r[0] && r[0].transcript) || '';
          if (r.isFinal) dictFinal += t; else interim += t;
        }
        const join = (dictBase && !/\s$/.test(dictBase) ? dictBase + ' ' : dictBase) + dictFinal + interim;
        inputEl.value = join;
        autoGrow();
        updateSendBtn();
      };
      recog.onerror = (ev) => {
        const code = ev && ev.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') toast('마이크 권한이 거부됐어. 브라우저 설정에서 마이크를 허용해줘', 2800);
        else if (code === 'no-speech') toast('말소리가 안 들렸어. 다시 눌러줘', 1800);
        else if (code === 'audio-capture') toast('마이크를 찾지 못했어', 2000);
        else if (code !== 'aborted') toast('받아쓰기 오류: ' + code, 2000);
      };
      recog.onend = () => {
        if (dictating) { dictating = false; recog = null; updateSendBtn(); saveDraft(inputEl.value); }
      };
      recog.start();
      dictating = true;
      updateSendBtn();
      if (!/^ko/i.test(SR.lang || 'ko-KR')) { /* noop */ }
    } catch (e) {
      dictating = false; recog = null; updateSendBtn();
      toast('받아쓰기를 시작하지 못했어', 2000);
    }
  }

  /* ── 복사 · 좋아요 · 읽어주기 · 공유 · 다시 생성 ── */
  let speakingId = null;
  function copyText(text, btn, doneMsg) {
    const done = () => {
      toast(doneMsg || '복사했어', 1200);
      if (btn) { btn.classList.add('copied'); setTimeout(() => btn.classList.remove('copied'), 1500); }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    else fallbackCopy(text, done);
  }
  function stripForSpeech(md) {
    let s = String(md || '');
    s = s.replace(/```[\s\S]*?```/g, ' 코드 블록. ');
    s = s.replace(/\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g, ' 수식 ');
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    s = s.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '');
    s = s.replace(/[*_`~|]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s;
  }
  function setSpeaking(id) {
    speakingId = id;
    messagesEl.querySelectorAll('[data-speak]').forEach(b => b.classList.toggle('on', b.dataset.speak === id));
  }
  function speakMsg(id) {
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance === 'undefined') { toast('이 브라우저는 읽어주기를 지원하지 않아', 2000); return; }
    const m = findMsg(id);
    if (!m || !m.content) return;
    if (speakingId === id) { try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ } setSpeaking(null); return; }
    try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    const text = stripForSpeech(m.content);
    if (!text) return;
    const u = new window.SpeechSynthesisUtterance(text);
    u.lang = 'ko-KR';
    try {
      const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
      const ko = (voices || []).find(v => /^ko/i.test(v.lang || ''));
      if (ko) u.voice = ko;
    } catch (e) { /* ignore */ }
    u.onend = () => { if (speakingId === id) setSpeaking(null); };
    u.onerror = () => { if (speakingId === id) setSpeaking(null); };
    setSpeaking(id);
    try { window.speechSynthesis.speak(u); } catch (e) { setSpeaking(null); toast('읽어주기를 시작하지 못했어', 1800); }
  }
  async function shareMsg(id) {
    const m = findMsg(id);
    if (!m || !m.content) return;
    const text = m.content;
    if (navigator.share) {
      try { await navigator.share({ title: 'CPA 풀이', text: text }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; /* 취소 */ }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('공유를 지원하지 않아 복사했어', 1700), () => fallbackCopy(text, () => toast('복사했어', 1200)));
    } else fallbackCopy(text, () => toast('공유를 지원하지 않아 복사했어', 1700));
  }
  let regenMsgId = null;
  function openRegenSheet(id) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const m = findMsg(id);
    if (!m || m.role !== 'assistant') return;
    regenMsgId = id;
    const opts = [['', '현재 설정으로 (' + settings.effort + ')'], ['high', 'high — 더 꼼꼼하게'], ['xhigh', 'xhigh — 가장 꼼꼼하게']];
    regenListEl.innerHTML = opts.map(([e, label], i) =>
      `<button class="opt${i === 0 ? ' active' : ''}" type="button" data-regen-eff="${e}"><b>${esc(label)}</b>${i === 0 ? '<span class="check">✓</span>' : ''}</button>`
    ).join('');
    openSheet('regen');
  }

  /* ── 내보내기 ── */
  function exportStamp() { const d = new Date(); const p = n => String(n).padStart(2, '0'); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()); }
  function downloadFile(name, text, mime) {
    try {
      const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) { toast('내보내기에 실패했어', 1800); }
  }
  function exportJson() {
    const data = {
      app: 'CPA 풀이', version: APP_VERSION, exportedAt: new Date().toISOString(),
      projects: projects.map(p => ({ id: p.id, name: p.name, instructions: p.instructions || '', files: (p.files || []).map(f => ({ id: f.id, name: f.name, size: f.size })), createdAt: p.createdAt, updatedAt: p.updatedAt })),
      chats: chats.filter(c => !c.temp).map(c => ({
        id: c.id, title: c.title, projectId: c.projectId || null, pinned: !!c.pinned, createdAt: c.createdAt, updatedAt: c.updatedAt,
        messages: c.messages.map(m => { const o = Object.assign({}, m); if (o.images && o.images.length) { o.imgCount = o.images.length; delete o.images; } return o; }),
      })),
      postmortems: postmortems.map(r => ({
        id: r.id, ts: r.ts, wrongLine: r.wrongLine, cause: r.cause, reason: r.reason, status: r.status,
        hits: r.hits, misses: r.misses, lastReviewAt: r.lastReviewAt, source: r.source, chatId: r.chatId || null,
      })),
    };
    downloadFile('cpa-study-' + exportStamp() + '.json', JSON.stringify(data, null, 2), 'application/json');
    toast('JSON으로 내보냈어 (사진 파일은 개수만)', 1800);
  }
  function exportMarkdown() {
    const lines = [];
    for (const c of sortedChats(chats.filter(x => !x.temp))) {
      const p = c.projectId ? getProject(c.projectId) : null;
      lines.push('# ' + (c.title || '새 대화') + (p ? '  (프로젝트: ' + p.name + ')' : ''));
      lines.push('', '_내보낸 시각: ' + new Date().toLocaleString('ko-KR') + '_', '');
      for (const m of c.messages) {
        lines.push(m.role === 'user' ? '## 나' : '## CPA 풀이');
        let body = m.content || '';
        if (m.files && m.files.length) body += (body ? '\n\n' : '') + m.files.map(f => '[첨부 파일: ' + (f.name || 'file') + ']\n\n' + (f.text || '')).join('\n\n');
        if (!body && m.imgCount) body = '(사진 ' + m.imgCount + '장)';
        lines.push(body, '');
      }
      lines.push('---', '');
    }
    if (postmortems.length) {
      lines.push('# 오답 부검 노트', '');
      for (const r of postmortems.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0))) {
        lines.push('- [' + r.cause + '] ' + r.wrongLine + (r.reason ? ' — ' + r.reason : '') + ' (' + pmStatusLabel(r) + ')');
      }
      lines.push('');
    }
    downloadFile('cpa-study-' + exportStamp() + '.md', lines.join('\n'), 'text/markdown;charset=utf-8');
    toast('Markdown으로 내보냈어', 1600);
  }

  function switchChat(id) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); closeDrawer(); return; }
    const target = chats.find(c => c.id === id);
    if (!target) return;
    if (tempMode && !target.temp) discardTempChats();
    stopDictation(true);
    if (pmMode) exitPmMode();
    if (editingMsgId) cancelEdit();
    if (!target.temp) setPendingProject(null);
    currentId = id;
    if (!target.temp) { try { localStorage.setItem(LS_CURRENT, id); } catch (e) { /* ignore */ } }
    closeDrawer();
    renderAll();
    scrollBottom(true);
    const c = getCurrentChat();
    hydrateImages(c);
  }
  function newChat(projectId) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    stopDictation(true);
    if (pmMode) exitPmMode();
    if (editingMsgId) cancelEdit();
    setPendingProject(tempMode ? null : (projectId || null));
    currentId = null;
    try { localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
    closeDrawer();
    renderTempUI();
    renderAll();
    inputEl.focus();
  }
  function deleteChat(id) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const i = chats.findIndex(c => c.id === id);
    if (i < 0) return;
    if (!confirm('이 대화를 삭제할까? 되돌릴 수 없어.')) return;
    if (editingMsgId && chats[i].messages.some(m => m.id === editingMsgId)) cancelEdit();
    if (speakingId && chats[i].messages.some(m => m.id === speakingId)) { try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ } setSpeaking(null); }
    const c = chats.splice(i, 1)[0];
    for (const m of c.messages) {
      imgSaved.delete(m.id);
      if ((m.images && m.images.length) || m.imgCount > 0) idbDel(SENT_IMG_STORE, m.id);
    }
    if (currentId === id) { currentId = chats.length ? sortedChats(chats)[0].id : null; try { if (currentId) localStorage.setItem(LS_CURRENT, currentId); else localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ } }
    saveChats();
    renderChatList();
    renderAll();
    toast('대화를 삭제했어', 1300);
  }

  /* ───────────────────────── 이벤트 ───────────────────────── */
  function handleImageFiles(files) {
    if (!files.length) return;
    const room = MAX_IMAGES - pendingImages.length;
    if (room <= 0) { toast('사진은 최대 ' + MAX_IMAGES + '장까지', 1800); return; }
    const take = files.slice(0, room);
    const run = async () => {
      imgBusy++;
      renderAttachments();
      updateSendBtn();
      for (const f of take) {
        try {
          const entry = await processPhoto(f);
          pendingImages.push(entry);
          renderAttachments();
          persistPendingNow();
        } catch (e) {
          toast((e && e.message) || '사진을 넣지 못했어', 2000);
        }
      }
      imgBusy = Math.max(0, imgBusy - 1);
      renderAttachments();
      updateSendBtn();
      if (files.length > room) toast('사진은 최대 ' + MAX_IMAGES + '장까지 넣을 수 있어', 1800);
    };
    run();
  }

  function userMsgText(m) {
    let t = m.content || '';
    if (m.files && m.files.length) t += (t ? '\n\n' : '') + fileBlockText(m.files);
    return t;
  }

  function bindEvents() {
    btnMenu.addEventListener('click', openDrawer);
    el('drawer').querySelectorAll('[data-close="drawer"]').forEach(n => n.addEventListener('click', closeDrawer));
    drawerNew.addEventListener('click', () => newChat(null));
    drawerSettings.addEventListener('click', () => { drawerEl.hidden = true; openSheet('settings'); });
    window.addEventListener('popstate', () => {
      // 사진 자르기 모달이 열려 있으면 뒤로가기로 모달만 닫는다 (앱을 빠져나가지 않게)
      if (!cropModal.hidden) { closeCrop(true); return; }
      if (!activeOverlay) return;
      const name = activeOverlay;
      activeOverlay = null;
      overlayPushed = false;
      if (name === 'chatmenu' || name === 'project') { hideOverlay(name); drawerEl.hidden = false; renderDrawer(); }
      else hideOverlay(name);
    });
    drawerTheme.addEventListener('click', () => { settings.theme = settings.theme === 'dark' ? 'light' : 'dark'; saveSettings(); applyTheme(); });
    btnModel.addEventListener('click', () => openSheet('model'));
    modelSheet.querySelectorAll('[data-close="model"]').forEach(n => n.addEventListener('click', () => closeSheet('model')));
    modelListEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-model]');
      if (!b) return;
      settings.model = b.dataset.model;
      saveSettings();
      renderModelSheet();
      renderTopbar();
      toast(settings.model + '로 바꿨어', 1300);
    });
    effortSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-effort]');
      if (!b) return;
      settings.effort = b.dataset.effort;
      saveSettings();
      renderModelSheet();
      renderTopbar();
    });
    settingsSheet.querySelectorAll('[data-close="settings"]').forEach(n => n.addEventListener('click', () => closeSheet('settings')));
    // v1.3.5 프롬프트 모드 세그 · 강사 프롬프트 원문 시트
    if (promptModeSeg) promptModeSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-promptmode]');
      if (!b) return;
      settings.promptMode = b.dataset.promptmode === 'raw' ? 'raw' : 'instructor';
      saveSettings();
      renderPromptModeUI();
      toast('프롬프트 모드: ' + promptModeLabel(settings.promptMode), 1500);
    });
    if (el('btnPromptPreview')) el('btnPromptPreview').addEventListener('click', () => openSheet('prompt'));
    if (promptSheet) {
      promptSheet.querySelectorAll('[data-close="prompt"]').forEach(n => n.addEventListener('click', () => closeSheet('prompt')));
      if (el('btnPromptClose')) el('btnPromptClose').addEventListener('click', () => closeSheet('prompt'));
      if (el('btnPromptRestore')) el('btnPromptRestore').addEventListener('click', () => {
        if (settings.promptMode !== 'instructor') {
          settings.promptMode = 'instructor';
          saveSettings();
          renderPromptModeUI();
          renderPromptSheet();
          toast('강사(기본) 프롬프트로 되돌렸어', 1700);
        } else {
          renderPromptSheet();
          toast('이미 강사(기본) · 원문 그대로야', 1500);
        }
      });
      if (el('btnPromptCopy')) el('btnPromptCopy').addEventListener('click', () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(INSTRUCTOR_PROMPT).then(() => toast('강사 프롬프트 원문을 복사했어', 1400), () => toast('복사하지 못했어', 1400));
          else toast('복사하지 못했어', 1400);
        } catch (e) { toast('복사하지 못했어', 1400); }
      });
    }
    btnNew.addEventListener('click', () => newChat(null));
    themeSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-theme]');
      if (!b) return;
      settings.theme = b.dataset.theme;
      saveSettings();
      applyTheme();
    });
    if (settingsModelSeg) settingsModelSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sm]');
      if (!b) return;
      settings.model = b.dataset.sm;
      saveSettings();
      renderSettingsSegs();
      renderModelSheet();
      renderTopbar();
    });
    if (settingsEffortSeg) settingsEffortSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-se]');
      if (!b) return;
      settings.effort = b.dataset.se;
      saveSettings();
      renderSettingsSegs();
      renderModelSheet();
      renderTopbar();
    });
    setKey.addEventListener('input', () => { settings.apiKey = setKey.value.trim(); saveSettings(); renderKeyHint(); });
    setBase.addEventListener('input', () => { settings.baseUrl = setBase.value.trim() || DEFAULT_BASE; saveSettings(); renderKeyHint(); });
    if (el('btnRestorePrevKey')) el('btnRestorePrevKey').addEventListener('click', () => {
      if (!settings.apiKeyPrev) return;
      settings.apiKey = settings.apiKeyPrev;
      settings.baseUrl = settings.apiKeyPrevBase || LEGACY_BASE;
      settings.apiKeyPrev = '';
      settings.apiKeyPrevBase = '';
      saveSettings();
      setKey.value = settings.apiKey;
      setBase.value = settings.baseUrl;
      renderKeyHint();
      toast('이전 APIMaster 키와 주소로 되돌렸어', 2200);
    });
    if (setInstr) setInstr.addEventListener('input', () => { settings.customInstructions = setInstr.value; saveSettings(); });
    if (swTempChat) swTempChat.addEventListener('click', () => setTempMode(!tempMode));
    if (tempExitBtn) tempExitBtn.addEventListener('click', () => setTempMode(false));
    if (projModelSeg) projModelSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pm]');
      if (!b) return;
      projDefaultModel = b.dataset.pm || '';
      renderProjModelSegs();
    });
    if (projEffortSeg) projEffortSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pe]');
      if (!b) return;
      projDefaultEffort = b.dataset.pe || '';
      renderProjModelSegs();
    });
    bindCrop();
    el('btnShowKey').addEventListener('click', () => {
      const show = setKey.type === 'password';
      setKey.type = show ? 'text' : 'password';
      el('btnShowKey').textContent = show ? '숨기기' : '보기';
    });
    el('btnExportJson').addEventListener('click', exportJson);
    el('btnExportMd').addEventListener('click', exportMarkdown);

    /* ── 오답 부검 노트 (v1.4.0) ── */
    if (el('drawerPostmortem')) el('drawerPostmortem').addEventListener('click', () => { drawerEl.hidden = true; openPmSheet(); });
    if (el('attachPostmortem')) el('attachPostmortem').addEventListener('click', () => { attachSheet.hidden = true; openPmSheet(); }); // 히스토리 상태는 openSheet가 교체한다 (closeSheet처럼 back()을 섞으면 새 시트가 바로 닫힘)
    if (el('pmCancel')) el('pmCancel').addEventListener('click', exitPmMode);
    const pmSheetEl = el('postmortemSheet');
    if (pmSheetEl) {
      pmSheetEl.querySelectorAll('[data-close="postmortem"]').forEach(n => n.addEventListener('click', () => closeSheet('postmortem')));
      if (el('pmClose')) el('pmClose').addEventListener('click', () => closeSheet('postmortem'));
      if (el('pmPickPhoto')) el('pmPickPhoto').addEventListener('click', () => { closeSheet('postmortem'); activatePmMode(); try { fileInput.click(); } catch (e) { /* ignore */ } });
      if (el('pmPickCamera')) el('pmPickCamera').addEventListener('click', () => { closeSheet('postmortem'); activatePmMode(); try { cameraInput.click(); } catch (e) { toast('카메라를 열지 못했어', 1800); } });
      if (el('pmManualToggle')) el('pmManualToggle').addEventListener('click', () => { pmManualOpen = !pmManualOpen; renderPmSheet(); if (pmManualOpen) { const i = el('pmManualLine'); if (i) i.focus(); } });
      if (el('pmManualCancel')) el('pmManualCancel').addEventListener('click', () => { pmManualOpen = false; renderPmSheet(); });
      if (el('pmManualSave')) el('pmManualSave').addEventListener('click', () => {
        const line = el('pmManualLine'); const rsn = el('pmManualReason');
        const v = line ? line.value.replace(/\s+/g, ' ').trim() : '';
        if (!v) { toast('처음 틀린 줄을 입력해줘', 1500); if (line) line.focus(); return; }
        addPostmortem({ wrongLine: v, cause: pmManualCause, reason: rsn ? rsn.value : '', source: 'manual' });
        pmManualOpen = false; renderPmSheet(); toast('오답 노트에 저장했어', 1500);
      });
      pmSheetEl.addEventListener('click', (e) => {
        const fl = e.target.closest('[data-pmfilter]');
        if (fl) { pmFilter = fl.dataset.pmfilter; renderPmSheet(); return; }
        const hit = e.target.closest('[data-pmhit]'); if (hit) { pmReview(hit.dataset.pmhit, true); return; }
        const miss = e.target.closest('[data-pmmiss]'); if (miss) { pmReview(miss.dataset.pmmiss, false); return; }
        const ed = e.target.closest('[data-pmedit]');
        if (ed) {
          const r = postmortems.find(x => x.id === ed.dataset.pmedit);
          if (r) { pmEditId = r.id; pmEditCause = r.cause; pmEditLine = r.wrongLine; pmEditReason = r.reason; renderPmList(); }
          return;
        }
        const ec = e.target.closest('[data-pmeditcause]');
        if (ec) {
          // 원인 칩을 누르면 목록을 다시 그리므로, 입력 중이던 줄·이유를 먼저 초안에 담아 둔다
          const item = ec.closest('.pm-item');
          if (item) {
            const li = item.querySelector('.pm-edit-line'); const rs = item.querySelector('.pm-edit-reason');
            if (li) pmEditLine = li.value;
            if (rs) pmEditReason = rs.value;
          }
          pmEditCause = ec.dataset.pmeditcause; renderPmList(); return;
        }
        const sv = e.target.closest('[data-pmsave]');
        if (sv) {
          const item = sv.closest('.pm-item'); const r = postmortems.find(x => x.id === sv.dataset.pmsave);
          if (r) {
            const line = item && item.querySelector('.pm-edit-line'); const rsn = item && item.querySelector('.pm-edit-reason');
            const rawLine = line ? line.value : pmEditLine;
            const rawReason = rsn ? rsn.value : pmEditReason;
            const v = String(rawLine || '').replace(/\s+/g, ' ').trim().slice(0, 160);
            if (v) r.wrongLine = v;
            r.reason = String(rawReason || '').replace(/\s+/g, ' ').trim().slice(0, 200);
            r.cause = PM_CAUSES.indexOf(pmEditCause) !== -1 ? pmEditCause : r.cause;
            savePostmortems();
          }
          pmEditId = null; renderPmSheet(); toast('오답 기록을 수정했어', 1300); return;
        }
        const cn = e.target.closest('[data-pmeditcancel]'); if (cn) { pmEditId = null; renderPmList(); return; }
        const dl = e.target.closest('[data-pmdel]'); if (dl) { pmDelete(dl.dataset.pmdel); return; }
        const mc = e.target.closest('[data-pmcause]'); if (mc) { pmManualCause = mc.dataset.pmcause; renderPmManualCauses(); return; }
      });
    }

    /* ── 메모리 토글 · 관리 ── */
    const toggleSwitch = (sw, key, label) => sw.addEventListener('click', () => {
      settings[key] = !settings[key];
      saveSettings();
      renderMemoryUI();
      toast(label + (settings[key] ? ' 켬' : ' 끔'), 1200);
    });
    toggleSwitch(swMemoryRef, 'memoryRef', '저장된 메모리 참조');
    toggleSwitch(swHistoryRef, 'historyRef', '채팅 기록 참조');
    toggleSwitch(swAutoMemory, 'autoMemory', '자동 학습 메모리');
    const toggleCalc = () => {
      settings.calcTool = !settings.calcTool;
      saveSettings();
      renderMemoryUI();
      toast('계산 검산 도구(calc) ' + (settings.calcTool ? '켬 · 요청에 tools 스키마 첨부' : '끔 · tools 없이 전송'), 1600);
    };
    if (swCalcTool) swCalcTool.addEventListener('click', toggleCalc);
    if (swCalcTool2) swCalcTool2.addEventListener('click', toggleCalc);
    btnMemoryManage.addEventListener('click', () => openSheet('memory'));
    memorySheet.querySelectorAll('[data-close="memory"]').forEach(n => n.addEventListener('click', () => closeSheet('memory')));
    memDone.addEventListener('click', () => closeSheet('memory'));
    const doAddMemory = () => {
      const v = memInput.value.trim();
      if (!v) { toast('메모리 내용을 입력해줘', 1400); return; }
      addMemory(v, 'manual');
      memInput.value = '';
      renderMemList(); renderMemoryUI();
      toast('메모리를 추가했어', 1300);
    };
    memAdd.addEventListener('click', doAddMemory);
    memInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); doAddMemory(); } });
    memListEl.addEventListener('click', (e) => {
      const ed = e.target.closest('[data-memedit]');
      if (ed) { editingMemId = ed.dataset.memedit; renderMemList(); return; }
      const sv = e.target.closest('[data-memsave]');
      if (sv) {
        const item = sv.closest('.mem-item');
        const inp = item && item.querySelector('.mem-edit-input');
        const m = memories.find(x => x.id === sv.dataset.memsave);
        const v = inp ? inp.value.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_CHARS) : '';
        if (m && v) { m.text = v; m.updatedAt = Date.now(); saveMemories(); }
        editingMemId = null; renderMemList(); renderMemoryUI();
        toast('메모리를 수정했어', 1300);
        return;
      }
      const cn = e.target.closest('[data-memcancel]');
      if (cn) { editingMemId = null; renderMemList(); return; }
      const dl = e.target.closest('[data-memdel]');
      if (dl) {
        memories = memories.filter(x => x.id !== dl.dataset.memdel);
        saveMemories(); renderMemList(); renderMemoryUI();
        toast('메모리를 삭제했어', 1300);
      }
    });
    memClear.addEventListener('click', () => {
      if (!memories.length) { toast('지울 메모리가 없어', 1200); return; }
      if (!confirm('저장된 메모리를 모두 지울까? 되돌릴 수 없어.')) return;
      memories = [];
      saveMemories(); renderMemList(); renderMemoryUI();
      toast('메모리를 모두 지웠어', 1400);
    });
    btnClearAll.addEventListener('click', () => {
      if (streaming) { toast('답변 받는 중이야'); return; }
      if (!confirm('대화 기록을 모두 지울까? 되돌릴 수 없어.')) return;
      chats = [];
      currentId = null;
      editingMsgId = null;
      try { localStorage.removeItem(LS_CHATS); localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
      idbClear(SENT_IMG_STORE);
      closeSheet('settings');
      renderAll();
      toast('대화 기록을 지웠어', 1400);
    });

    /* ── 첨부 (+) 바텀시트 ── */
    btnPhoto.addEventListener('click', () => openSheet('attach'));
    attachSheet.querySelectorAll('[data-close="attach"]').forEach(n => n.addEventListener('click', () => closeSheet('attach')));
    el('attachCamera').addEventListener('click', () => { closeSheet('attach'); try { cameraInput.click(); } catch (e) { toast('카메라를 열지 못했어', 1800); } });
    el('attachGallery').addEventListener('click', () => { closeSheet('attach'); try { fileInput.click(); } catch (e) { /* ignore */ } });
    el('attachFile').addEventListener('click', () => { closeSheet('attach'); try { docInput.click(); } catch (e) { /* ignore */ } });

    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
      handleImageFiles(files);
    });
    cameraInput.addEventListener('change', () => {
      const files = Array.from(cameraInput.files || []);
      cameraInput.value = '';
      handleImageFiles(files);
    });
    docInput.addEventListener('change', async () => {
      const files = Array.from(docInput.files || []);
      docInput.value = '';
      for (const f of files) {
        const name = f.name || 'file';
        const isImage = /^image\//.test(f.type || '') || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(name);
        if (isImage) {
          if (pendingImages.length >= MAX_IMAGES) { toast('사진은 최대 ' + MAX_IMAGES + '장까지', 1800); continue; }
          imgBusy++; renderAttachments(); updateSendBtn();
          try { pendingImages.push(await processPhoto(f)); renderAttachments(); persistPendingNow(); }
          catch (e) { toast((e && e.message) || '사진을 넣지 못했어', 2000); }
          finally { imgBusy = Math.max(0, imgBusy - 1); renderAttachments(); updateSendBtn(); }
          continue;
        }
        const textLike = /^text\//.test(f.type || '') || /\.(txt|md|markdown|csv|tsv|json|jsonl|log|ya?ml|xml|html?|css|js|ts|py|sql|ini|cfg)$/i.test(name);
        const blocked = /\.(pdf|docx?|xlsx?|pptx?|hwp|hwpx|zip|rar|7z|apk|mp4|mov|mp3|wav|exe)$/i.test(name);
        if (!textLike || blocked) { toast('이 파일은 못 읽어: ' + name + ' · 텍스트(txt·md·csv·json)나 사진으로 넣어줘', 2600); continue; }
        if (pendingFiles.length >= MAX_FILES) { toast('파일은 최대 ' + MAX_FILES + '개까지', 1800); continue; }
        if (f.size > 2 * 1024 * 1024) { toast('파일이 너무 커: ' + name + ' (최대 2MB)', 2200); continue; }
        try {
          let text = await f.text();
          let truncated = false;
          if (text.length > MAX_FILE_CHARS) { text = text.slice(0, MAX_FILE_CHARS); truncated = true; }
          const used = pendingFiles.reduce((n, x) => n + x.text.length, 0);
          if (used + text.length > MAX_FILE_TOTAL_CHARS) { text = text.slice(0, Math.max(0, MAX_FILE_TOTAL_CHARS - used)); truncated = true; }
          if (!text.trim()) { toast('빈 파일이야: ' + name, 1800); continue; }
          pendingFiles.push({ id: uid(), name: name, size: f.size || text.length, text: text, truncated: truncated });
          if (truncated) toast('파일이 길어서 앞부분만 넣었어: ' + name, 2200);
          renderAttachments(); persistPendingNow(); updateSendBtn();
        } catch (e) { toast('파일을 읽지 못했어: ' + name, 2000); }
      }
    });

    /* ── 입력창: 받아쓰기 · 보내기 ── */
    btnMic.addEventListener('click', toggleDictation);
    btnSend.addEventListener('click', stopOrSend);
    editCancelBtn.addEventListener('click', () => { if (!streaming) cancelEdit(); });
    inputEl.addEventListener('input', () => {
      autoGrow();
      updateSendBtn();
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => saveDraft(inputEl.value), 250);
      maybeReloadForUpdate();
    });
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
        e.preventDefault();
        if (!streaming) sendCurrent();
      }
    });
    attachRow.addEventListener('click', (e) => {
      const rma = e.target.closest('[data-rmatt]');
      if (rma) {
        pendingImages = pendingImages.filter(p => p.id !== rma.dataset.rmatt);
        renderAttachments(); persistPendingNow(); updateSendBtn();
        return;
      }
      const rmf = e.target.closest('[data-rmfile]');
      if (rmf) {
        pendingFiles = pendingFiles.filter(f => f.id !== rmf.dataset.rmfile);
        renderAttachments(); persistPendingNow(); updateSendBtn();
        return;
      }
      // 사진 썸네일을 누르면 자르기·회전 모달
      const chipImg = e.target.closest('.attach-chip img');
      if (chipImg) {
        const chip = chipImg.closest('.attach-chip');
        const idx = pendingImages.findIndex(p => p.id === (chip ? chip.dataset.att : ''));
        if (idx >= 0) openCrop(idx);
      }
    });

    /* ── 드로어: 검색 · 프로젝트 ── */
    drawerSearchEl.addEventListener('input', () => { drawerSearch = drawerSearchEl.value || ''; renderChatList(); });
    btnNewProject.addEventListener('click', () => openProjectSheet(null));
    projectListEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-openproj]');
      if (b) openProjectView(b.dataset.openproj);
    });
    projectBackBtn.addEventListener('click', closeProjectView);
    projectEditBtn.addEventListener('click', () => { if (drawerProjectId) openProjectSheet(drawerProjectId); });
    projectNewChatBtn.addEventListener('click', () => { if (drawerProjectId) newChat(drawerProjectId); });

    chatListEl.addEventListener('click', (e) => {
      const more = e.target.closest('[data-morechat]');
      if (more) { openChatMenu(more.dataset.morechat); return; }
      const del = e.target.closest('[data-delchat]');
      if (del) { deleteChat(del.dataset.delchat); return; }
      const op = e.target.closest('[data-chat]');
      if (op) switchChat(op.dataset.chat);
    });

    /* ── 대화 ⋯ 메뉴 ── */
    chatMenuSheet.querySelectorAll('[data-close="chatmenu"]').forEach(n => n.addEventListener('click', () => {
      closeSheet('chatmenu'); drawerEl.hidden = false; renderDrawer();
    }));
    el('chatRenameSave').addEventListener('click', () => {
      const c = chats.find(x => x.id === chatMenuId);
      if (!c) return;
      c.title = (chatRenameInput.value || '').trim().slice(0, 60) || '새 대화';
      saveChats();
      closeSheet('chatmenu'); drawerEl.hidden = false; renderDrawer(); renderAll();
      toast('이름을 바꿨어', 1300);
    });
    chatPinBtn.addEventListener('click', () => {
      const c = chats.find(x => x.id === chatMenuId);
      if (!c) return;
      c.pinned = !c.pinned;
      saveChats();
      closeSheet('chatmenu'); drawerEl.hidden = false; renderDrawer();
      toast(c.pinned ? '상단에 고정했어' : '고정을 풀었어', 1300);
    });
    chatProjectChips.addEventListener('click', (e) => {
      const b = e.target.closest('[data-setproj]');
      if (!b) return;
      const c = chats.find(x => x.id === chatMenuId);
      if (!c) return;
      const pid = b.dataset.setproj || null;
      c.projectId = pid && getProject(pid) ? pid : null;
      saveChats();
      closeSheet('chatmenu'); drawerEl.hidden = false; renderDrawer(); renderAll();
      const p = c.projectId ? getProject(c.projectId) : null;
      toast(p ? ('「' + p.name + '」 프로젝트로 옮겼어') : '프로젝트에서 뺐어', 1500);
    });
    chatDeleteBtn.addEventListener('click', () => {
      const id = chatMenuId;
      closeSheet('chatmenu');
      deleteChat(id);
      drawerEl.hidden = false; renderDrawer();
    });

    /* ── 프로젝트 시트 ── */
    projectSheet.querySelectorAll('[data-close="project"]').forEach(n => n.addEventListener('click', () => {
      closeSheet('project'); drawerEl.hidden = false; renderDrawer();
    }));
    projAddFile.addEventListener('click', () => { try { projFileInput.click(); } catch (e) { /* ignore */ } });
    projFileInput.addEventListener('change', () => {
      const files = Array.from(projFileInput.files || []);
      projFileInput.value = '';
      addProjectFiles(files);
    });
    projFilesEl.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rmpf]');
      if (!rm) return;
      const id = rm.dataset.rmpf;
      projDraftFiles = projDraftFiles.filter(f => f.id !== id);
      idbDel(PROJECT_FILE_STORE, id);
      renderProjFiles();
    });
    projSave.addEventListener('click', saveProjectSheet);
    projDelete.addEventListener('click', () => {
      if (!editingProjectId) return;
      const id = editingProjectId;
      if (!confirm('프로젝트를 삭제할까? 대화는 남고 프로젝트 소속·지침·참고 파일만 지워져.')) return;
      closeSheet('project');
      deleteProject(id);
      editingProjectId = null;
      drawerEl.hidden = false; renderDrawer();
    });

    /* ── 내 메시지 메뉴 ── */
    userSheet.querySelectorAll('[data-close="usermenu"]').forEach(n => n.addEventListener('click', () => closeSheet('usermenu')));
    userCopyBtn.addEventListener('click', () => {
      const m = findMsg(userMenuMsgId);
      closeSheet('usermenu');
      if (m) { const t = userMsgText(m); if (t) copyText(t); }
    });
    userEditBtn.addEventListener('click', () => { if (userMenuMsgId) startEditMessage(userMenuMsgId); });

    /* ── 다시 생성 시트 ── */
    regenSheet.querySelectorAll('[data-close="regen"]').forEach(n => n.addEventListener('click', () => closeSheet('regen')));
    regenListEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-regen-eff]');
      if (!b) return;
      const eff = b.dataset.regenEff || null;
      const id = regenMsgId;
      closeSheet('regen');
      if (id) regenerateAssistant(id, eff);
    });

    /* ── 메시지 클릭 · 길게 누르기 ── */
    let lpTimer = null, lpX = 0, lpY = 0, lpFired = false;
    const cancelLp = () => { clearTimeout(lpTimer); lpTimer = null; };
    messagesEl.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const regenBtn = e.target.closest('[data-regen]');
      const userMsg = e.target.closest('.msg.user');
      const target = regenBtn || userMsg;
      if (!target) return;
      lpFired = false;
      lpX = e.clientX || 0; lpY = e.clientY || 0;
      clearTimeout(lpTimer);
      lpTimer = setTimeout(() => {
        lpTimer = null;
        lpFired = true;
        if (regenBtn) openRegenSheet(regenBtn.dataset.regen);
        else openUserMenu(userMsg.dataset.id);
      }, 520);
    });
    messagesEl.addEventListener('pointerup', cancelLp);
    messagesEl.addEventListener('pointercancel', cancelLp);
    messagesEl.addEventListener('pointerleave', cancelLp);
    messagesEl.addEventListener('pointermove', (e) => {
      if (lpTimer && (Math.abs((e.clientX || 0) - lpX) > 10 || Math.abs((e.clientY || 0) - lpY) > 10)) cancelLp();
    });
    messagesEl.addEventListener('contextmenu', (e) => {
      const regenBtn = e.target.closest('[data-regen]');
      const userMsg = e.target.closest('.msg.user');
      if (regenBtn) { e.preventDefault(); openRegenSheet(regenBtn.dataset.regen); }
      else if (userMsg) { e.preventDefault(); openUserMenu(userMsg.dataset.id); }
    });
    messagesEl.addEventListener('click', (e) => {
      const op = e.target.closest('[data-openpm]');
      if (op) { openPmSheet(); return; }
      const rt = e.target.closest('[data-retry]');
      if (rt) { retryAssistant(rt.dataset.retry); return; }
      const cp = e.target.closest('[data-copy]');
      if (cp) {
        const m = findMsg(cp.dataset.copy);
        if (m && m.content) copyText(m.content, cp);
        return;
      }
      const fb = e.target.closest('[data-fb]');
      if (fb) {
        const m = findMsg(fb.dataset.fbid);
        if (!m) return;
        const val = fb.dataset.fb;
        m.feedback = m.feedback === val ? null : val;
        saveChats();
        const wrap = fb.closest('.msg-actions');
        if (wrap) wrap.querySelectorAll('[data-fb]').forEach(b => b.classList.toggle('on', m.feedback === b.dataset.fb));
        return;
      }
      const sp = e.target.closest('[data-speak]');
      if (sp) { speakMsg(sp.dataset.speak); return; }
      const sh = e.target.closest('[data-share]');
      if (sh) { shareMsg(sh.dataset.share); return; }
      const br = e.target.closest('[data-branch]');
      if (br) { branchFromMessage(br.dataset.branch); return; }
      const rg = e.target.closest('[data-regen]');
      if (rg) {
        if (lpFired) { lpFired = false; return; }
        regenerateAssistant(rg.dataset.regen, null);
        return;
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { clearTimeout(draftTimer); saveDraft(inputEl.value); }
    });
    window.addEventListener('pagehide', () => { clearTimeout(draftTimer); saveDraft(inputEl.value); });
    chatScroll.addEventListener('scroll', () => { stickBottom = isNearBottom(); });
  }
  let draftTimer = null;

  function fallbackCopy(text, done) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      done();
    } catch (e) { toast('복사에 실패했어', 1400); }
  }

  /* ───────────────────────── 화면 높이 · 키보드 ───────────────────────── */
  // Chrome이 interactive-widget=resizes-content를 무시하는 환경에서도 키보드에 입력창이 가리지 않게
  function bindViewport() {
    if (!window.visualViewport) return;
    const vv = window.visualViewport;
    let raf = 0;
    const apply = () => {
      raf = 0;
      const zoomed = Math.abs((vv.scale || 1) - 1) > 0.01;
      const kb = window.innerHeight - vv.height - (vv.offsetTop || 0);
      if (!zoomed && kb > 120) {
        appEl.style.height = vv.height + 'px';
        appEl.style.transform = vv.offsetTop ? 'translateY(' + vv.offsetTop + 'px)' : '';
      } else {
        appEl.style.height = '';
        appEl.style.transform = '';
      }
      if (stickBottom) scrollBottom(false);
    };
    const sync = () => { if (!raf) raf = requestAnimationFrame(apply); };
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    inputEl.addEventListener('focus', () => {
      setTimeout(sync, 60);
      setTimeout(() => { if (stickBottom) scrollBottom(false); }, 320);
    });
  }

  /* ───────────────────────── 서비스 워커 ───────────────────────── */
  let pendingUpdateReload = false;
  function maybeReloadForUpdate() {
    if (!pendingUpdateReload) return;
    if (streaming || inputEl.value.trim() || pendingImages.length || activeOverlay) return;
    location.reload();
  }
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      // 첫 설치 때는 이미 새 파일로 열었으니 새로고침하지 않는다 (불필요한 두 번 로드 방지)
      if (!hadController) return;
      // 새 버전 서비스 워커가 제어를 넘겨받으면 즉시 새 화면으로 교체 (두 번째 실행에야 바뀌는 문제 방지)
      if (!streaming && !inputEl.value.trim() && !pendingImages.length && !activeOverlay) { location.reload(); return; }
      pendingUpdateReload = true; // 입력 중·답변 중이면 끝난 뒤 교체
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
        try { reg.update(); } catch (e) { /* ignore */ }
      }).catch(() => { /* ignore */ });
    });
  }

  /* ───────────────────────── 시작 ───────────────────────── */
  async function restoreState() {
    // 새로고침 직전 문서가 언로드하며 롤백 저장을 마쳤을 수 있어, 저장본을 다시 읽어 맞춘다
    await new Promise(r => setTimeout(r, 80));
    chats = loadChats().filter(c => c.messages && c.messages.length);
    for (const c of chats) {
      for (const m of c.messages) {
        if (m && m.role === 'assistant' && !m.content && !m.error && !m.aborted) {
          m.error = '답변이 도중에 끊겼어. 다시 시도해줘.'; m.canRetry = true;
        }
      }
    }
    try {
      const cid = localStorage.getItem(LS_CURRENT) || null;
      currentId = (cid && chats.some(c => c.id === cid)) ? cid : (chats.length ? chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id : null);
    } catch (e) { /* ignore */ }
    // 초안 글자 복원
    const d = readDraft();
    if (d && !inputEl.value) { inputEl.value = d; autoGrow(); }
    // 프로젝트·메모리·대기 사진·대기 파일 복원
    projects = loadProjects();
    memories = loadMemories();
    try {
      pendingProjectId = localStorage.getItem(LS_PENDING_PROJECT) || null;
      if (pendingProjectId && !getProject(pendingProjectId)) { pendingProjectId = null; localStorage.removeItem(LS_PENDING_PROJECT); }
    } catch (e) { pendingProjectId = null; }
    const p = await idbGet(DRAFT_STORE, 'pendingImages');
    if (Array.isArray(p) && p.length && !pendingImages.length) {
      pendingImages = p.filter(x => x && x.url).map(x => ({ id: x.id || uid(), url: x.url, width: x.width || 0, height: x.height || 0 }));
      renderAttachments();
    }
    const pf = await idbGet(DRAFT_STORE, 'pendingFiles');
    if (Array.isArray(pf) && pf.length && !pendingFiles.length) {
      pendingFiles = pf.filter(x => x && x.text).map(x => ({ id: x.id || uid(), name: x.name || 'file', size: x.size || 0, text: x.text, truncated: !!x.truncated }));
      renderAttachments();
    }
    // 전송 중에 앱이 닫혔으면: 빈 답변 메시지·질문을 지우고 질문·사진을 입력창에 되살린다
    let inf = null;
    try { inf = JSON.parse(localStorage.getItem(LS_INFLIGHT) || 'null'); } catch (e) { inf = null; }
    if (inf && inf.chatId) {
      try { localStorage.removeItem(LS_INFLIGHT); } catch (e) { /* ignore */ }
      const chat = chats.find(c => c.id === inf.chatId);
      if (chat) {
        const ai = chat.messages.findIndex(m => m.id === inf.asstId);
        const am = ai >= 0 ? chat.messages[ai] : null;
        const ui0 = chat.messages.findIndex(m => m.id === inf.userMsgId);
        const um0 = ui0 >= 0 ? chat.messages[ui0] : null;
        if (am && !am.content && !am.reasoning) {
          if (d && um0 && um0.content && d !== um0.content) {
            // 답변을 기다리는 중에 다음 질문을 입력하고 있었다면: 보냈던 질문은 남기고 '다시 시도' 오류로 표시
            am.error = '답변 받는 중에 앱이 닫혔어. 다시 시도해줘.'; am.canRetry = true;
          } else {
            chat.messages.splice(ai, 1);
            if (ui0 >= 0) {
              const um = um0;
              if (!d && um.content) { inputEl.value = um.content; autoGrow(); saveDraft(um.content); }
              if ((!pendingImages.length) && um.imgCount) {
                const arr = await idbGet(SENT_IMG_STORE, um.id);
                if (Array.isArray(arr) && arr.length) {
                  pendingImages = arr.map((url, i) => ({ id: uid(), url: url, width: 0, height: 0 }));
                  renderAttachments(); persistPendingNow();
                }
              }
              if ((!pendingFiles.length) && um.files && um.files.length) {
                pendingFiles = um.files.map(f => Object.assign({}, f));
                renderAttachments(); persistPendingNow();
              }
              chat.messages.splice(ui0, 1);
            }
            if (!chat.messages.length) {
              const ci = chats.indexOf(chat); if (ci >= 0) chats.splice(ci, 1);
              if (currentId === chat.id) currentId = chats.length ? chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id : null;
              try { if (currentId) localStorage.setItem(LS_CURRENT, currentId); else localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
            }
          }
          saveChats();
        }
      }
    }
    // 위 복원·롤백이 화면에 바로 보이도록 다시 그린다
    renderAll();
    const cur = getCurrentChat();
    if (cur && cur.messages.length) scrollBottom(true);
    updateSendBtn();
  }

  async function init() {
    chats = chats.filter(c => c.messages && c.messages.length);
    // 생각 과정 도중에 새로고침·종료로 끊긴 답변(본문 없음)도 다시 시도할 수 있게 표시
    for (const c of chats) {
      for (const m of c.messages) {
        if (m && m.role === 'assistant' && !m.content && !m.error && !m.aborted) {
          m.error = '답변이 도중에 끊겼어. 다시 시도해줘.'; m.canRetry = true;
        }
      }
    }
    if (!currentId || !chats.some(c => c.id === currentId)) {
      currentId = chats.length ? chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id : null;
    }
    applyTheme();
    bindEvents();
    bindViewport();
    renderTempUI();
    renderAll();
    if (chats.length) scrollBottom(true);
    restoreState().then(() => {
      const c = getCurrentChat();
      if (c) hydrateImages(c);
      updateSendBtn();
    });
    registerSW();
    // 진단·테스트용
    window.__cpa = {
      version: APP_VERSION,
      renderMarkdown: renderMarkdown,
      state: () => ({
        settings: settings, chats: chats, currentId: currentId, projects: projects, memories: memories, pendingProjectId: pendingProjectId, drawerProjectId: drawerProjectId,
        pending: pendingImages.map(p => ({ id: p.id, width: p.width, height: p.height })), pendingFiles: pendingFiles.map(f => ({ id: f.id, name: f.name, size: f.size, text: f.text, truncated: !!f.truncated })),
        editingMsgId: editingMsgId, draft: readDraft(), tempMode: tempMode, postmortems: postmortems, pmMode: pmMode,
      }),
      apiEffort: apiEffort,
      priceFor: priceFor,
      isApiMasterBase: isApiMasterBase,
      isUnoRouterBase: isUnoRouterBase,
      calcEval: calcEval,
      calcTool: CALC_TOOL,
      instructorPrompt: INSTRUCTOR_PROMPT,
      promptModes: PROMPT_MODES,
      processPhoto: processPhoto,
      normalizeBase: normalizeBase,
      parsePostmortem: parsePostmortem,
      setTimeouts: (c, i) => { if (c) connectTimeoutMs = c; if (i) streamIdleTimeoutMs = i; return { connectTimeoutMs: connectTimeoutMs, streamIdleTimeoutMs: streamIdleTimeoutMs }; },
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

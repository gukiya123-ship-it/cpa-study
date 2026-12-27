# CPA 풀이 (cpa-study)

CPA 문제 사진을 올리면 풀이·계산식을 바로 풀어주는 초경량 AI 채팅 PWA.

- GitHub Pages: <https://gukiya123-ship-it.github.io/cpa-study/> (현재 **v1.3.4**)
- 설치: 앱 주소 접속 → 브라우저 메뉴 「홈 화면에 추가」 (Android WebAPK / iOS 홈 화면 앱)
- 폰에 설치된 앱은 서비스 워커가 새 버전을 받아 즉시 새 화면으로 바뀐다.

## v1.3.4 — API 중계 교체: UnoRouter 기본값 (기존 APIMaster 주소·키는 백업/복원)

- **기본 API 주소 = UnoRouter** `https://api.unorouter.com/v1` (그룹 auto = 모델별 최저가 라우팅). 1회 마이그레이션(`cpaStudy.migrated.v134.unorouter`): 기존 주소가 `apimaster.ai`/`openlux`/비어 있으면 주소를 UnoRouter로 바꾸고, **기존 APIMaster 키는 `apiKeyPrev`에 백업한 뒤 비운다**(UnoRouter에서는 통하지 않기 때문).
- **키 다시 넣기 안내**: 설정 시트의 API 키 아래에 “UnoRouter 키를 붙여넣어 줘” 안내 + **`이전 APIMaster 키 복원`** 버튼(누르면 백업한 키와 `https://apimaster.ai/v1` 주소로 한 번에 되돌림). 키는 계속 이 기기 localStorage에만 남는다(저장소에 하드코딩 없음).
- **단가표 갱신**: UnoRouter 실측(auto 최저가 그룹, 수수료 없음) — `gpt-6.3-astra` $0.288/$1.44, `gpt-6.2-sol` $0.058/$0.290 (1M 토큰, APIMaster 실청구의 약 0.66배·0.51배). 캐시 읽기 할인율도 UnoRouter는 입력가의 0.05×(APIMaster로 되돌리면 기존 0.1×·1.05 수수료표를 다시 씀).
- **청구 헤더**: `X-APIMaster-Include-Billing: true`는 APIMaster 주소일 때만 보낸다(UnoRouter에는 표준 `Authorization`/`Content-Type`만). UnoRouter 응답에는 `apimaster_billing`이 없으므로 답변 아래 메타는 `입력 N · 출력 M · ≈ $x`만 표시(오류 없음).
- **JS 변경 없음**: 모델(`gpt-6.3-astra`/`gpt-6.2-sol`)·추론(`light`→전송 `low`, `medium`, `high`, `xhigh`)·사진 `detail:'high'`·calc 도구·프로젝트/메모리/분기/자르기 등 v1.3.1~1.3.3 기능 그대로. UnoRouter `gpt-6.3-astra`·`gpt-6.2-sol`는 모두 vision·tools·reasoning·streaming·system을 지원함을 모델 페이지에서 확인.
- **오류 안내 보강**: 401/403은 서버 메시지 짧게 덧붙임(UnoRouter `consent_required` 등), 402는 “한도·가격 제한에 걸렸어” 문구.

## v1.3.3 — 맞춤형 지침 · 임시 채팅 · 사진 자르기/회전 · 대화 분기 · 프로젝트 기본 모델 · 계산 검산 도구(calc)

- **맞춤형 지침(전역)**: 설정 → `맞춤형 지침` 텍스트. 비워 두면 system 없이 쌩 전송, 입력돼 있을 때만 system으로 포함.
- **임시 채팅**: 드로어의 `임시 채팅` 스위치. 켜면 대화 목록·localStorage·IndexedDB에 저장하지 않고, 메모리 참조·자동 학습 저장도 하지 않는다(1회용). 상단 `일반 채팅으로`로 종료하면 임시 대화는 버려진다.
- **사진 자르기 · 회전**: 첨부한 사진 썸네일을 누르면 모달에서 90° 회전 + 네 모서리 핸들/드래그로 크롭 → 적용 시 2048px 이하 JPEG(0.92)로 교체(최대 4장·`detail:'high'` 유지).
- **대화 분기**: 답변 액션 줄의 분기 버튼으로 그 답변까지의 대화를 새 대화(`제목 · 분기`)로 복제해 바로 이어가기.
- **프로젝트별 기본 모델·추론강도**: 프로젝트 편집에서 `기본 모델`·`기본 추론 강도`(기본값 따름 포함)를 지정하면 그 프로젝트 대화의 새 요청·다시 생성에 적용.
- **계산 검산 도구(calc)**: 설정·모델 시트의 토글(기본 OFF). 켜면 요청에 최소 영문 tools 스키마(JSON 180자 · `name: calc`, `description: 'Evaluate math expression'`, `expr` 필수)가 붙고, 모델이 `calc`를 호출하면 브라우저 안의 안전한 수식 평가기(`eval` 없음: 사칙연산·괄호·거듭제곱·sqrt/ln/log/exp/pow/round/min/max/sum/avg·npv/pv/fv/irr)로 계산해 `tool` 메시지로 돌려준다. 최대 4라운드, 400으로 도구가 거부되면 빼고 재전송, 결과는 답변 아래 `계산 검산 N회` 접이식으로 표시. **Pyodide(파이썬) 자동 다운로드는 하지 않는 가벼운 브라우저 수식 계산기**이며, OpenAI 공식 앱의 비공개 내부 튜닝을 복제한 것이 아니다.
- 테스트: 로컬 목 API E2E **224/224 PASS** (`tmp/cpa-diag/test_v133.py`).

## v1.3.2 — 버튼 내부 기능 · 프로젝트 · 학습 메모리

- **`+` 첨부 바텀시트**: 카메라(`capture="environment"`) · 사진(갤러리, 최대 4장, 2048px·JPEG 0.92·`detail:'high'`) · 파일(txt·md·csv·json 등 텍스트 파일은 본문에 안전하게 첨부, 이미지 파일은 사진 첨부, PDF 등은 안내 토스트). 파일은 각 12,000자·메시지당 24,000자·최대 4개로 제한.
- **입력창 마이크(받아쓰기)**: Web Speech API(`ko-KR`) 실시간 받아쓰기. 입력이 비었을 때만 마이크가 보이고, 글자가 들어오면 전송(↑), 스트리밍 중이면 중단(■). 미지원·권한 거부 시 토스트.
- **답변 액션 줄**: 복사(✓ 전환) · 좋아요/싫어요(로컬 저장·재접속 유지) · 읽어주기(`speechSynthesis` ko-KR 재생/정지) · 다시 생성(길게 누르면 high/xhigh 선택 시트) · 공유(`navigator.share`, 미지원 시 복사). 메타(입력·출력·비용·ch#)는 작게 유지.
- **사용자 말풍선 길게 누르기(우클릭)**: 복사 · 수정 후 다시 보내기(그 메시지부터 대화를 갈아끼우고 재전송, 취소 가능).
- **드로어**: 대화 검색(제목·본문) · 대화 `⋯` 메뉴(이름 바꾸기 · 상단 고정 · 프로젝트로 이동/빼기 · 삭제) · 프로젝트 목록/뷰.
- **프로젝트**: 생성·편집·삭제. 지침(Instructions)을 입력했을 때만 그 프로젝트 대화에 `system` 메시지로 전달하고, 비워 두면 기존처럼 쌩 전송. 참고 파일(txt·md·csv·json, 최대 5개·30,000자 컨텍스트)은 IndexedDB(`projectFiles`)에만 저장하고 system 컨텍스트로 포함. 프로젝트 안 `새 대화`는 자동 소속.
- **학습 메모리**: 설정의 토글 3종 — `저장된 메모리 참조`(기본 ON, 메모리 0개면 아무것도 안 보냄) · `채팅 기록 참조`(기본 OFF) · `자동 학습 메모리`(기본 ON, 무료 로컬 규칙). `메모리 관리`에서 추가·수정·개별 삭제·전체 삭제. `기억해 줘: …` · `메모리: …` · `… 기억해줘` 문장을 감지해 API 추가 호출 없이 로컬 저장.
- **설정 시트 확장**: API 키 · Base URL · 모델 · 추론 강도 · 테마 · 메모리 토글/관리 · 대화 내보내기(JSON/Markdown, API 키 제외) · 전체 삭제.
- **v1.3.1 수정 포함**: 사진 전송 후 재실행 시 첨부가 입력창에 되살아나던 버그, 생각 과정만 오고 본문 없는 응답의 오류+다시 시도, 중단·롤백 레이스, 스트림 abort 미처리 거부, 안드로이드 뒤로가기로 드로어/시트 닫기, 키보드 `interactive-widget=resizes-content`+visualViewport 보정, KaTeX 글꼴 오프라인 캐시, 고강도 추론 거부 시 low 폴백, DB v2(`projectFiles`).

## v1.3.0 — GPT 앱 판박이 (검정 배경 · 흰 글씨)

- **기본 테마 = 다크**: 바탕 `#000000`, 글씨 `#ececec`, 사용자 말풍선 `#2f2f2f`, 입력창 `#303030`. 설정에서 라이트로 바꿀 수 있다.
- **화면 구성은 GPT 앱 그대로**: 상단 `[☰] [gpt-6.3-astra · light ▾] [새 대화]`, 빈 화면 「무엇이든 물어보세요」, 하단 둥근 입력창(+ 사진첨부 · 전송/중단 버튼), 왼쪽 드로어(대화 목록·새 대화·설정·테마).
- **군더더기 제거**: 과목 칩·과목 자동 분류·웹검색·함정 메모·요약집·북마크·검산·2모델 비교·플래시카드·채점/힌트 모드·계산 도구(tools)·비용 대시보드를 모두 걷어냈다.
- **전송 방식**: 시스템 프롬프트 없이(쌩) `POST {baseUrl}/chat/completions` · `model: gpt-6.3-astra` · `reasoning_effort: low`(UI 표시 `light`) · `stream: true` · `stream_options: { include_usage: true }` · 헤더 `X-APIMaster-Include-Billing: true`. 직전 16개 메시지까지 문맥으로 보낸다.
- **모델·추론 강도**(상단 가운데 버튼): 모델 `gpt-6.3-astra`(기본) / `gpt-6.2-sol`(가성비), 추론 `light`(→low) / `medium` / `high` / `xhigh`.
- **마크다운 렌더**: KaTeX 수식(`$…$`, `$$…$$`, `\(…\)`, `\[…\]`) · 표(가로 스크롤, 숫자 열 자동 우측 정렬) · 코드 블록 · 인용 · 링크. 모두 검정 배경 대비로 맞췄다.
- **사진**: 최대 4장 · 긴 변 2048px · JPEG 0.92 · 자동 선명화(오토레벨·국소 대비·언샤프) · `image_url.detail: 'high'`. 보낸 사진은 IndexedDB(`cpaStudyDraftDB` → `sentImages`)에만 저장하고 localStorage에는 개수만 남긴다.
- **임시저장**: 입력 중인 질문(localStorage `cpaStudy.draft.v1`)과 대기 중 사진(IndexedDB `kv.pendingImages`)을 저장해 두고, 앱을 다시 열면 그대로 복원한다. 전송 성공(첫 토큰 도착) 때만 초안을 지우고, 실패·중단 시 질문·사진을 입력창에 되돌린다.
- **오류 처리**: 400(추론 강도 거부 → 빼고 재전송, stream_options 거부 → 빼고 재전송, stream 거부 → 비스트리밍 폴백), 429/5xx는 1.2~2.5초 간격으로 최대 2회 재시도, JSON 응답(비스트리밍) 폴백, 스트림 중 오류 시 받은 부분은 유지하고 `다시 시도` 버튼 표시.
- **이전 버전 호환**: localStorage 키(`cpaStudy.settings.v1`·`cpaStudy.chats.v1`·`cpaStudy.current.v1`)를 그대로 써서 기존 API 키·주소·대화가 유지된다. 첫 실행에서 1회만 테마를 다크로, 모델을 `gpt-6.3-astra`·추론 `light`로, 주소가 OpenLux면 APIMaster(`https://apimaster.ai/v1`)로 바꾼다(`cpaStudy.migrated.v130.gptClone`).
- **서비스 워커 v1.3.0**: 페이지(navigate)는 `cache: 'no-store'`로 항상 네트워크에서 받고, `skipWaiting` + `clients.claim` 뒤 앱이 `controllerchange`를 받으면 즉시 새로고침한다.

## 단가 (UnoRouter 실측 · 2026-12-27 기준)

- `gpt-6.3-astra` 입력 $0.288 / 출력 $1.44 (1M 토큰) — auto 최저가 그룹 0.036×(a7-supplier-id-2730-7951), 수수료 없음 · 캐시 읽기 $0.0144
- `gpt-6.2-sol` 입력 $0.058 / 출력 $0.290 (1M 토큰) — auto 최저가 그룹 0.029×(a7-supplier-id-121-1973), 수수료 없음 · 캐시 읽기 $0.0029
- 실호출 검증(전환사채 희석EPS, high): astra 1,698자·추론 45토큰·27.0초·$0.001618 / sol 649자·추론 68토큰·12.9초·$0.000148 — 둘 다 정답(872.73원/813.33원)
- (이전) APIMaster 공개 단가: astra $0.4172/$2.0860, sol $0.1073/$0.5366, 청구 ×1.05 — `PRICES_APIMASTER`에 남겨 두어 되돌리면 자동 적용

## 파일

- `index.html` — 화면 껍데기 · 설정/모델 시트 · 드로어
- `styles.css` — 다크(기본)/라이트 테마 · 마크다운/KaTeX · 입력창
- `app.js` — 상태·사진 처리·마크다운/수식·API 스트리밍·렌더·이벤트·서비스워커 등록 (진단용 `window.__cpa`)
- `sw.js` — 서비스 워커(캐시 `cpa-study-v1.3.4`), 앱 껍데기·CDN만 캐시, AI API는 캐시 안 함
- `manifest.webmanifest` · 아이콘
- `data.js` — 과거 버전용 데이터(현재 미사용)

## 변경 기록

- **v1.3.4** (2026-12-27): API 중계 교체 — 기본 주소 UnoRouter(`https://api.unorouter.com/v1`), 단가표 갱신, APIMaster 키 백업·복원 버튼, 청구 헤더 조건부
- **v1.3.3** (2026-12-27): 맞춤형 지침·임시 채팅·사진 자르기/회전·대화 분기·프로젝트 기본 모델/추론강도·계산 검산 도구(calc)

- **v1.3.2** (2026-12-27): 첨부 바텀시트(카메라/사진/파일)·받아쓰기·답변 액션 줄·사용자 메시지 편집·드로어 검색/메뉴·프로젝트(지침·참고 파일)·학습 메모리(참조/기록 참조/자동 학습)
- **v1.3.1** (2026-12-27): 사진 재발생·본문 없는 응답·롤백 레이스·abort 거부·뒤로가기·키보드·오프라인 글꼴 수정

- **v1.3.0** (2026-12-27): GPT 앱 판박이 재작성 — 다크 기본 · 단순 UI · 쌩 gpt-6.3-astra 스트리밍 · KaTeX/표/코드 · 오류 폴백 · 사진/초안 임시저장 · SW 즉시 갱신
- **v1.2.7** (9e54867): 기본 gpt-6.3-astra·light·쌩 + 계산 도구(tools) + 응답 메타
- **v1.2.6** (e4ddd4c): 질문·사진 임시저장 · 풀이 깊이 복구
- **v1.2.5** (90de637/2952d29): 정답 카드 상단 · 사진 detail high · 웹검색 기본 OFF
- **v1.2.4** (78230e4/73e0aae): 웹검색·과목 분류·검산 등 (v1.3.0에서 제거)
- **v1.2.3** (46fcbaf) · **v1.2.2** (ad13a17) · **v1.2.1** (b0f46cd) · **v1.2.0** (f6a9210) · **v1.1.0** (7c6d0b5) · **v1.0.0** (8f7f37d)

# CPA 풀이 (cpa-study)

CPA 문제 사진을 올리면 풀이·계산식을 바로 풀어주는 초경량 AI 채팅 PWA.

- GitHub Pages: <https://gukiya123-ship-it.github.io/cpa-study/> (현재 **v1.3.0**)
- 설치: 앱 주소 접속 → 브라우저 메뉴 「홈 화면에 추가」 (Android WebAPK / iOS 홈 화면 앱)
- 폰에 설치된 앱은 서비스 워커가 새 버전을 받아 즉시 새 화면으로 바뀐다.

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

## 단가 (APIMaster 공개 단가 · 2026-12-27 기준)

- `gpt-6.3-astra` 입력 $0.4172 / 출력 $2.0860 (1M 토큰)
- `gpt-6.2-sol` 입력 $0.1073 / 출력 $0.5366 (1M 토큰)
- 실제 청구는 default 그룹 5% 수수료가 붙어 ≈ 1.05배 (응답의 `apimaster_billing.total_cost`가 실청구 — 답변 아래에 표시)

## 파일

- `index.html` — 화면 껍데기 · 설정/모델 시트 · 드로어
- `styles.css` — 다크(기본)/라이트 테마 · 마크다운/KaTeX · 입력창
- `app.js` — 상태·사진 처리·마크다운/수식·API 스트리밍·렌더·이벤트·서비스워커 등록 (진단용 `window.__cpa`)
- `sw.js` — 서비스 워커(캐시 `cpa-study-v1.3.0`), 앱 껍데기·CDN만 캐시, AI API는 캐시 안 함
- `manifest.webmanifest` · 아이콘
- `data.js` — 과거 버전용 데이터(현재 미사용)

## 변경 기록

- **v1.3.0** (2026-12-27): GPT 앱 판박이 재작성 — 다크 기본 · 단순 UI · 쌩 gpt-6.3-astra 스트리밍 · KaTeX/표/코드 · 오류 폴백 · 사진/초안 임시저장 · SW 즉시 갱신
- **v1.2.7** (9e54867): 기본 gpt-6.3-astra·light·쌩 + 계산 도구(tools) + 응답 메타
- **v1.2.6** (e4ddd4c): 질문·사진 임시저장 · 풀이 깊이 복구
- **v1.2.5** (90de637/2952d29): 정답 카드 상단 · 사진 detail high · 웹검색 기본 OFF
- **v1.2.4** (78230e4/73e0aae): 웹검색·과목 분류·검산 등 (v1.3.0에서 제거)
- **v1.2.3** (46fcbaf) · **v1.2.2** (ad13a17) · **v1.2.1** (b0f46cd) · **v1.2.0** (f6a9210) · **v1.1.0** (7c6d0b5) · **v1.0.0** (8f7f37d)

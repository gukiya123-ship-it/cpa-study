# CPA 풀이 — 초경량 CPA 문제 풀이 AI 채팅 PWA

문제 사진을 찍어 올리면 풀이 과정과 LaTeX 수식을 풀어주는 모바일 퍼스트 PWA.
GitHub Pages: <https://gukiya123-ship-it.github.io/cpa-study/> (현재 v1.1.0)

## 핵심 기능
- **모델 프리셋 칩**: `gpt-6.2-sol`(기본) · `gpt-6.3-astra` · `claude-sonnet-5-5` · `claude-opus-5-6` · `claude-haiku-5-5` + 설정에서 모델 ID 직접 추가
- **추론 강도(reasoning_effort)**: 끔 / low / medium / high (기본 high). GPT 계열에만 보내고, 서버가 거부하면 자동으로 빼고 재시도
- **과목 모드**: 계산 3과목(중급회계·재무관리·원가) / 회계감사 / 자유 질문 — 짧은 시스템 프롬프트(~60토큰)만 전송
- **사진 첨부(Vision)**: **카메라 촬영 버튼**(`capture="environment"`)과 **갤러리 버튼** 분리, 클립보드 붙여넣기, 최대 1280px JPEG로 클라이언트 압축 후 base64 전송 (최대 3장)
- **문제 영역 자르기**: 첨부한 사진(카메라·갤러리 모두)을 누르면 캔버스 크롭 오버레이가 열려 문제만 잘라내 전송 (최대 1280px · JPEG 0.85)
- **북마크 · 오답노트(⭐)**: 답변 하단 ☆/★ 토글 → 드로어 `⭐ 북마크` 탭에서 과목별 필터(전체/계산 3과목/회계감사/자유 질문), 수식 렌더된 풀이 보기, 대화로 이동, 북마크 해제 (`cpaStudy.bookmarks.v1`, 전체 답변 저장)
- **과목 바꿀 때 추천 모델 자동 전환**(설정에서 끄기 가능): 계산 3과목 → `gpt-6.2-sol` · high / 회계감사 → `claude-sonnet-5-5` · medium / 자유 질문 → 유지
- **다시 풀기(↻)**: 답변 하단 ↻을 누르면 같은 문제를 지금 고른 모델·추론 강도로 다시 풀어줌
- **모바일 수식 맞춤**: 480px 이하에서 KaTeX display 축소·가로 스크롤 스무스
- **마크다운 + KaTeX 수식**: marked + KaTeX(CDN, 서비스 워커 캐시), HTML은 허용 목록으로 새니타이즈
- **SSE 스트리밍 + 중단 버튼**, 비스트리밍 JSON 폴백
- **토큰·캐시 투명성**: 답변마다 `입력 · 캐시 · 추론 · 출력 · ≈비용` 표시, 헤더에 이 대화 누적 비용 표시
- **대화 여러 개**: localStorage 저장, 드로어에서 전환·삭제·전체 삭제, 저장 공간 부족 시 오래된 사진 자동 정리
- **설정**: API 키·Base URL(OpenAI 호환 아무거나)·연결 확인·최대 토큰·커스텀 모델 — 키는 브라우저 localStorage에만 저장

## 파일
- `index.html`, `styles.css`, `app.js` — 앱 본체 (프레임워크·빌드 없음)
- `manifest.webmanifest` — `id: /cpa-study/`, `scope: ./`, standalone
- `sw.js` — 껍데기·CDN 캐시, AI API 요청은 캐시 안 함
- `icon-192.png`, `icon-512.png`, `icon-180.png`

## 사용 방법
1. <https://gukiya123-ship-it.github.io/cpa-study/> 접속 → 브라우저 메뉴 「홈 화면에 추가」
2. 설정(⚙)에서 OpenLux API 키 붙여넣기 → 「연결·키 확인」
3. 과목·모델·추론 강도 고르고 문제 사진을 찍어 보내기

## 비용 추정 기준
오픈럭스 최저 공개 단가(USD / 1M 토큰, 2026-12-23 기준)로 계산한 추정치이며, 캐시 토큰은 입력가의 10%로 계산합니다.
- `gpt-6.2-sol` $0.0735 / $0.3677
- `gpt-6.3-astra` $0.2942 / $1.471
- `claude-sonnet-5-5` $0.1765 / $0.8824
- `claude-opus-5-6` $0.7059 / $3.529
- `claude-haiku-5-5` $0.0176 / $0.0882

## 보안
- API 키·대화 내용은 전부 사용자 기기 localStorage에만 저장됩니다. 저장소에는 비밀이 없습니다.
- OpenAI 호환 `POST {baseUrl}/chat/completions` 로만 요청합니다.

/* CPA 풀이 — 초경량 CPA 문제 풀이 AI 채팅 PWA
 * - API 키는 이 브라우저의 localStorage에만 저장한다 (코드·저장소에 하드코딩 없음).
 * - OpenAI 호환 /chat/completions (기본: OpenLux) 스트리밍 SSE + 비스트리밍 폴백.
 */
(function () {
  'use strict';

  /* ───────────────────────── 상수 ───────────────────────── */
  const APP_VERSION = '1.2.1';
  const LS_SETTINGS = 'cpaStudy.settings.v1';
  const LS_CHATS = 'cpaStudy.chats.v1';
  const LS_CURRENT = 'cpaStudy.current.v1';
  const LS_BOOKMARKS = 'cpaStudy.bookmarks.v1';
  const LS_USAGE = 'cpaStudy.usage.v1';
  const DEFAULT_BASE = 'https://api.openlux.ai/v1';
  const HISTORY_LIMIT = 16;      // 문맥으로 보낼 최근 메시지 수
  const MAX_IMAGES = 3;          // 메시지당 첨부 사진 수
  const MAX_IMAGE_SIDE = 1800;   // 사진 리사이즈 최대 변 (작은 숫자·첨자·분수선 보존)
  const ENHANCE_QUALITY = 0.9;   // 보정·리사이즈 사진 JPEG 품질 (0.88~0.92)
  const BASE_QUALITY = 0.92;     // 보정 전 원본(베이스) JPEG 품질
  const CROP_QUALITY = 0.9;      // 잘라낸 사진 JPEG 품질
  const ENHANCE_MODES = ['auto', 'scan', 'off']; // 자동 선명 / 흑백 스캔 / 원본
  const ENHANCE_LABEL = { auto: '자동 선명 (권장)', scan: '흑백 스캔', off: '끄기' };
  const CACHE_RATE = 0.1;        // 캐시 토큰은 입력가의 10%로 추정
  const DAY_MS = 86400000;
  const DEFAULT_BUDGET = 2.0;    // 이번 달 예산 기본값 (USD)
  const REVIEW_DAYS = [1, 3, 7]; // 간격반복: 북마크 직후 1일 → 3일 → 7일 → 완료

  // 풀이 모드별 짧은 지시문 (~35토큰) — 사용자 메시지 끝에만 붙여 보낸다
  const MODE_PROMPTS = {
    grade: '[내 풀이 채점] 위 내 풀이 중 틀린 줄·누락 조건·정답만 짚어줘.',
    hint: '[힌트만] 정답·최종 숫자 빼고 첫 줄 식과 핵심 조건만 힌트로 줘.',
  };
  const MODE_LABEL = { grade: '🎯 내 풀이 채점', hint: '💡 힌트만' };

  // 최신 답변 아래 원탭 후속 질문
  const FOLLOWUPS = [
    { label: '더 쉽게 설명', text: '더 쉽게 설명해줘. 핵심만 짧게.' },
    { label: '함정 조건만', text: '이 문제의 함정 조건만 짚어줘.' },
    { label: '비슷한 변형 문제', text: '같은 유형의 비슷한 변형 문제 하나 내줘.' },
  ];

  // 과목을 바꿀 때 자동으로 맞춰 줄 추천 모델·추론 강도
  const RECOMMEND = {
    calc: { model: 'gpt-6.2-sol', effort: 'high' },
    audit: { model: 'claude-sonnet-5-5', effort: 'medium' },
  };
  const SUBJECT_LABEL = { calc: '계산 3과목', audit: '회계감사', free: '자유 질문' };

  // 오픈럭스 최저 공개 단가 (USD / 1M 토큰, 입력/출력) — 2026-12-23 기준
  const MODEL_PRESETS = [
    { id: 'gpt-6.2-sol', hint: '기본 · 계산 가성비', price: [0.0735, 0.3677] },
    { id: 'gpt-6.3-astra', hint: '고난도 계산', price: [0.2942, 1.471] },
    { id: 'claude-sonnet-5-5', hint: '회계감사·서술형', price: [0.1765, 0.8824] },
    { id: 'claude-opus-5-6', hint: '어려운 사례형', price: [0.7059, 3.529] },
    { id: 'claude-haiku-5-5', hint: '간단 암기·OX', price: [0.0176, 0.0882] },
  ];
  const EXTRA_PRICES = {
    'gpt-6.1-terra': [0.0368, 0.1838],
    'claude-sonnet-5-6': [0.3529, 1.765],
    'claude-opus-5-5': [0.353, 1.765],
    'gemini-helium': [0.2154, 1.077],
    'gemini-4-hydrogen': [0.2154, 1.077],
    'gemini-4-neon': [0.4308, 2.154],
    'gemini-4-carbon': [0.5744, 2.872],
  };

  // 과목별 짧은 시스템 프롬프트 (~60토큰)
  const SYSTEM_PROMPTS = {
    calc: '너는 CPA 2차 계산 문제 풀이 조수야. 한국어로 답하고 수식은 $...$ LaTeX로 써. 정답 → 풀이 논리·계산식 → 조건/함정 포인트 순서로 간결하게 답해.',
    audit: '너는 CPA 2차 회계감사 풀이 조수야. 한국어로 답해. 결론(O/X·의견) → 기준서 핵심 근거 → 헷갈리기 쉬운 예외 순으로 간결하게 답해.',
    free: '',
  };

  /* ───────────────────────── 상태 ───────────────────────── */
  function defaultSettings() {
    return {
      apiKey: '',
      baseUrl: DEFAULT_BASE,
      model: 'gpt-6.2-sol',
      effort: 'high',
      subject: 'calc',
      customModels: [],
      maxTokens: '',
      effortAll: false,
      autoModel: true,
      noEffortModels: [],
      noUsageModels: [],
      theme: 'light',       // 'light' | 'dark' | 'system'
      fontSize: 'normal',   // 'small' | 'normal' | 'large'
      mode: '',             // '' | 'grade' | 'hint'
      enhance: 'auto',      // 사진 자동 선명화 기본값: 'auto' | 'scan' | 'off'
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
  if (settings.theme !== 'dark' && settings.theme !== 'system') settings.theme = 'light';
  if (['small', 'normal', 'large'].indexOf(settings.fontSize) === -1) settings.fontSize = 'normal';
  if (settings.mode !== 'grade' && settings.mode !== 'hint') settings.mode = '';
  if (ENHANCE_MODES.indexOf(settings.enhance) === -1) settings.enhance = 'auto';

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
    try {
      localStorage.setItem(LS_CHATS, JSON.stringify(chats));
      return true;
    } catch (e) {
      // 저장 공간 부족 → 현재 대화를 제외한 오래된 대화의 사진부터 정리
      const older = chats.filter(c => c.id !== currentId).sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
      let freed = 0;
      for (const c of older) {
        for (const m of c.messages) {
          if (m.images && m.images.length) { freed += m.images.length; m.images = []; }
        }
        if (freed > 0) break;
      }
      try {
        localStorage.setItem(LS_CHATS, JSON.stringify(chats));
        if (freed) toast('저장 공간이 부족해서 오래된 사진을 정리했어');
        return true;
      } catch (e2) {
        // 그래도 부족하면 가장 최근 대화 3개만 남긴다
        chats = [...chats].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 3);
        if (!chats.some(c => c.id === currentId)) currentId = chats[0] ? chats[0].id : null;
        try {
          localStorage.setItem(LS_CHATS, JSON.stringify(chats));
          toast('저장 공간이 부족해서 오래된 대화를 정리했어');
          return true;
        } catch (e3) { return false; }
      }
    }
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
  let bmTagFilter = 'all';    // 'all' | '#태그'
  let bmDueOnly = false;      // 오늘 복습만
  let drawerQuery = '';       // 드로어 검색어 (대화·북마크 공용)
  let bmDetailId = null;
  let crop = null;            // 사진 자르기 상태
  let timer = { running: false, startAt: 0, acc: 0, visible: false, iv: null };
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
  const effortSelect = el('effortSelect');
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
  const testResultEl = el('testResult');
  const btnInstall = el('btnInstall');
  const lightbox = el('lightbox');
  const lightboxImg = el('lightboxImg');
  const toastEl = el('toast');
  const modeChipsEl = el('modeChips');
  const timerBar = el('timerBar');
  const timerMini = el('timerMini');
  const timerClock = el('timerClock');
  const timerToggle = el('timerToggle');
  const drawerSearch = el('drawerSearch');
  const drawerSearchClear = el('drawerSearchClear');
  const bmTagFiltersEl = el('bmTagFilters');
  const bmDueChip = el('bmDueChip');
  const reviewBadge = el('reviewBadge');
  const costPopover = el('costPopover');
  const calcModal = el('calcModal');
  const cheatModal = el('cheatModal');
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
  function isReasoningModel(id) { return /^(gpt-5|gpt-6|o\d)/i.test(String(id || '')); }

  function renderChips() {
    modelChips.innerHTML = allModels().map(m =>
      `<button class="chip${m.id === settings.model ? ' active' : ''}" data-model="${esc(m.id)}" title="${esc(m.id)}"><b>${esc(m.id)}</b><span>${esc(m.hint)}</span></button>`
    ).join('');
  }
  function renderSubject() {
    subjectSeg.querySelectorAll('.seg-btn').forEach(b => {
      const on = b.dataset.subject === settings.subject;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    effortSelect.value = settings.effort || 'high';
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
  }

  /* ───────────────────────── 풀이 모드 (채점 · 힌트만) ───────────────────────── */
  function renderModes() {
    if (!modeChipsEl) return;
    modeChipsEl.querySelectorAll('.mode-chip').forEach(b => {
      const on = settings.mode === b.dataset.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    updatePlaceholder();
  }
  function updatePlaceholder() {
    if (voice.listening) return;
    if (settings.mode === 'grade') inputEl.placeholder = '내 풀이를 붙여넣어줘…';
    else if (settings.mode === 'hint') inputEl.placeholder = '문제를 올리면 힌트만…';
    else inputEl.placeholder = '문제 사진·질문 입력…';
  }
  function toggleMode(mode) {
    settings.mode = settings.mode === mode ? '' : mode;
    saveSettings();
    renderModes();
    if (settings.mode) toast(MODE_LABEL[mode] + ' 모드 켬 · 다시 누르면 꺼져', 1600);
    else toast('기본 모드로 돌아왔어', 1300);
  }

  // 과목 변경 + (설정이 켜져 있으면) 추천 모델·추론 강도 자동 전환
  function setSubject(subj) {
    settings.subject = subj;
    let switched = false;
    const rec = RECOMMEND[subj];
    if (settings.autoModel !== false && rec && (settings.model !== rec.model || settings.effort !== rec.effort)) {
      settings.model = rec.model;
      settings.effort = rec.effort;
      switched = true;
    }
    saveSettings();
    renderSubject();
    if (switched) {
      renderChips();
      updateHeader();
      toast((SUBJECT_LABEL[subj] || subj) + ' → ' + settings.model + ' · ' + settings.effort, 1800);
    }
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
    return container.innerHTML;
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
        // KaTeX 宽度不线性，所以缩→量→再缩 반복 (최소 8px)
        for (let i = 0; i < 8 && need > avail + 1 && fs > 8.2; i++) {
          fs = Math.max(8, fs * (avail / need) * 0.97);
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
      cost = (uncached * price[0] + cached * price[0] * CACHE_RATE + completion * price[1]) / 1e6;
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
      c = { id: uid(), title: '', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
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

  function buildApiMessages(chat, endIdx) {
    const msgs = [];
    const sys = SYSTEM_PROMPTS[settings.subject] || '';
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
          for (const url of m.images) parts.push({ type: 'image_url', image_url: { url: url } });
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

  /* ───────────────────────── 렌더링 ───────────────────────── */
  function userHTML(m) {
    const imgs = (m.images || []).map((u, i) => `<img src="${u}" alt="첨부 사진 ${i + 1}">`).join('');
    const badge = m.mode && MODE_LABEL[m.mode] ? `<span class="mode-badge">${esc(MODE_LABEL[m.mode])}</span>` : '';
    return `<div class="msg user" data-id="${esc(m.id)}"><div class="bubble">` +
      (imgs ? `<div class="bubble-images">${imgs}</div>` : '') +
      badge +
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
    if (u.cost != null) cost = `<span class="cost" title="오픈럭스 최저 단가 기준 추정 · 캐시 토큰은 입력가의 10% 적용">≈ ${fmtUsd(u.cost)}</span>`;
    return `<span class="stats" title="total ${fmtInt(u.total)} tokens">${parts.join(' · ')}</span>${cost}`;
  }

  function assistantHTML(m, isStreaming, isLatest) {
    let body = '';
    if (m.reasoning) {
      const open = isStreaming && !m.content ? ' open' : '';
      body += `<details class="think"${open}><summary>${isStreaming && !m.content ? '생각 중…' : '생각 과정'}</summary><pre>${esc(m.reasoning)}</pre></details>`;
    }
    if (m.content) {
      body += `<div class="md">${renderMarkdown(m.content)}</div>`;
    } else if (isStreaming) {
      body += `<div class="typing"><i></i><i></i><i></i><span>${m.reasoning ? '생각 중…' : '답변 준비 중…'}</span></div>`;
    }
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
    const tag = `<span class="model-tag">${esc(m.model || '')}${m.effort && m.effort !== 'none' ? ' · ' + esc(m.effort) : ''}</span>`;
    return `<div class="msg assistant" data-id="${esc(m.id)}">${tag}<div class="bubble">${body}${foot}</div></div>`;
  }

  function updateHeader() {
    const chat = getCurrentChat();
    chatTitleEl.textContent = (chat && chat.title) ? chat.title : 'CPA 풀이';
    let meta = settings.model;
    let hasCost = false;
    if (chat) {
      const c = chatCost(chat);
      if (c != null && c > 0) { meta += ' · 이 대화 ≈ ' + fmtUsd(c); hasCost = true; }
    }
    const today = todaySpend();
    if (!hasCost && today > 0) meta += ' · 오늘 ≈ ' + fmtUsd(today);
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
        }
      }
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
        if (fresh) { node.replaceWith(fresh); fitDisplayMath(fresh); scrollBottom(false); }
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
      `<div class="attach-item" data-mode="${it.mode}"><img src="${it.url}" alt="첨부 ${i + 1}" data-crop="${i}" title="눌러서 문제 부분만 자르기">` +
      `<button class="att-crop" type="button" data-crop="${i}" aria-label="자르기" title="자르기"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 2v16h16M2 6h16v16"/></svg></button>` +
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

  /* ───────────────────────── 사진 자동 선명화 (v1.2.1) ─────────────────────────
   * 순수 JS Canvas 픽셀 연산만 사용 (외부 라이브러리 0개)
   *  1) 오토 레벨: 채널별 하위 1% ~ 상위 99% 를 0~255 로 펼쳐 어두운 조명·노란 형광등·그림자 보정
   *  2) 언샤프 마스크: 휘도 3×3 가우시안 블러 기반 샤프닝 (임계값으로 노이즈 과증폭 방지)
   *  3) 흑백 스캔(scan): 오츠(Otsu) 임계 + 부드러운 이진화로 종이 흰색·글씨 진한 검정
   *  4) 해상도: 긴 변 최대 1800px 유지, JPEG 0.9
   */
  function normalizeEnhanceMode(m) {
    return (m === 'scan' || m === 'off') ? m : 'auto';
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
    if (m === 'scan') {
      flattenIlluminationGray(data, w, h); // 그림자·그라디언트 평탄화
      boxBlurGray(data, w, h);            // 노이즈 억제
      const lumScan = new Uint8Array(w * h);
      applyAutoLevels(data, lumScan);
      applyUnsharpMaskLuma(data, w, h, 0.55, 3, lumScan);
      applyScanLook(data);
      despeckleScan(data, w, h);
      return imageData;
    }
    const lum = new Uint8Array(w * h);
    applyAutoLevels(data, lum);
    applyUnsharpMaskLuma(data, w, h, 0.7, 3, lum);
    return imageData;
  }

  // 문서 사진 자동 선명화: 긴 변 1800px 로 맞춰 캔버스에 그린 뒤 모드별 보정 → JPEG 0.9 dataURL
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
        pendingImages.push(entry);
      } catch (e) {
        toast(e.message || '사진을 넣지 못했어');
      }
    }
    renderAttachments();
    updateSendBtn();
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

  async function fetchWithRetry(url, payload, signal, model) {
    const p = Object.assign({}, payload);
    for (let attempt = 0; attempt < 5; attempt++) {
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + settings.apiKey.trim(),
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

  async function readStream(res, asst, onRender) {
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
      if (j && j.usage) asst.usage = makeUsage(j.usage, asst.model);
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
    const payload = { model: model, messages: apiMessages, stream: true };
    if (settings.noUsageModels.indexOf(model) === -1) payload.stream_options = { include_usage: true };
    const wantEffort = asst.effort && asst.effort !== 'none' &&
      (isReasoningModel(model) || settings.effortAll) &&
      settings.noEffortModels.indexOf(model) === -1;
    if (wantEffort) payload.reasoning_effort = asst.effort;
    const mt = parseInt(settings.maxTokens, 10);
    if (Number.isFinite(mt) && mt > 0) payload.max_tokens = mt;

    try {
      const res = await fetchWithRetry(url, payload, ctrl.signal, model);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.indexOf('json') !== -1) {
        // 비스트리밍 폴백
        const data = await res.json();
        if (data && data.error) throw new ApiError(0, String((data.error && data.error.message) || JSON.stringify(data.error)));
        const choice = data && data.choices && data.choices[0];
        const msg = (choice && (choice.message || choice.delta)) || {};
        if (typeof msg.reasoning_content === 'string') asst.reasoning = msg.reasoning_content;
        else if (typeof msg.reasoning === 'string') asst.reasoning = msg.reasoning;
        if (typeof msg.content === 'string') asst.content = msg.content;
        else if (Array.isArray(msg.content)) asst.content = msg.content.map(p => (p && p.text) || '').join('');
        if (choice && choice.finish_reason) asst.finish = choice.finish_reason;
        if (data && data.usage) asst.usage = makeUsage(data.usage, model);
        if (!asst.content && !asst.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      } else {
        await readStream(res, asst, () => updateStreamingMessage(chat, asst, false));
        if (!asst.content && !asst.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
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

  function startAssistant(chat, apiMessages) {
    const asst = {
      id: uid(), role: 'assistant', content: '', reasoning: '',
      model: settings.model, effort: settings.effort, subject: settings.subject,
      ts: Date.now(), usage: null, error: null,
    };
    chat.messages.push(asst);
    saveChats();
    renderAll();
    scrollBottom(true);
    runStream(chat, asst, apiMessages);
  }

  function sendCurrent() {
    if (streaming) return;
    const text = inputEl.value.trim();
    const images = pendingImages.map(it => it.url);
    if (!text && !images.length) return;
    if (!settings.apiKey || !settings.apiKey.trim()) {
      toast('설정에서 API 키를 먼저 넣어줘');
      openSettings();
      return;
    }
    const chat = ensureChat();
    const userMsg = { id: uid(), role: 'user', content: text, images: images, ts: Date.now() };
    if (settings.mode) userMsg.mode = settings.mode;
    chat.messages.push(userMsg);
    if (!chat.title) chat.title = makeTitle(text, images.length);
    chat.updatedAt = Date.now();

    const apiMessages = buildApiMessages(chat);

    inputEl.value = '';
    autoGrow();
    pendingImages = [];
    renderAttachments();

    startAssistant(chat, apiMessages);
  }

  // 원탭 후속 질문처럼 입력창을 거치지 않고 바로 보내기
  function sendQuickText(text) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    text = String(text || '').trim();
    if (!text) return;
    if (!settings.apiKey || !settings.apiKey.trim()) { toast('설정에서 API 키를 먼저 넣어줘'); openSettings(); return; }
    const chat = ensureChat();
    const userMsg = { id: uid(), role: 'user', content: text, images: [], ts: Date.now() };
    chat.messages.push(userMsg);
    if (!chat.title) chat.title = makeTitle(text, 0);
    chat.updatedAt = Date.now();
    const apiMessages = buildApiMessages(chat);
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
    chat.messages.splice(idx, 1);
    const apiMessages = buildApiMessages(chat);
    const asst = {
      id: uid(), role: 'assistant', content: '', reasoning: '',
      model: model, effort: effort, subject: settings.subject,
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
    const apiMessages = buildApiMessages(chat);
    const asst = {
      id: uid(), role: 'assistant', content: '', reasoning: '',
      model: settings.model, effort: settings.effort, subject: settings.subject,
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
    if (bmFilter !== 'all') list = list.filter(b => (b.subject || 'free') === bmFilter);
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
  function renderChatList() {
    const q = drawerQuery.trim().toLowerCase();
    let sorted = chats.filter(c => c.messages.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (q) {
      sorted = sorted.filter(c => {
        if (String(c.title || '').toLowerCase().indexOf(q) !== -1) return true;
        return c.messages.some(m => String(m.content || '').toLowerCase().indexOf(q) !== -1);
      });
    }
    if (!sorted.length) {
      chatListEl.innerHTML = '<p class="hint" style="text-align:center;padding:18px 0">' + (chats.length ? '검색 결과가 없어' : '저장된 대화가 없어') + '</p>';
      return;
    }
    chatListEl.innerHTML = sorted.map(c => {
      const sub = timeLabel(c.updatedAt) + ' · ' + c.messages.length + '개' + (c.messages.some(m => m.images && m.images.length) ? ' · 📷' : '');
      const active = c.id === currentId ? ' active' : '';
      return `<div class="chat-item${active}">
        <button class="ci-main" data-open="${esc(c.id)}"><span class="ci-title">${esc(c.title || '새 대화')}</span><span class="ci-sub">${esc(sub)}</span></button>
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
    testResultEl.textContent = '';
    testResultEl.className = 'test-result';
    renderCustomModels();
    renderDisplaySettings();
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
      `<p class="hint">${note} 오픈럭스 최저 공개 단가 기준 추정이라 실제 청구와 다를 수 있어.</p>`;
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

  /* ───────────────────────── 풀이 타이머 (스톱워치) ───────────────────────── */
  function fmtTimer(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    const pad = n => String(n).padStart(2, '0');
    return h > 0 ? h + ':' + pad(m) + ':' + pad(ss) : pad(m) + ':' + pad(ss);
  }
  function timerElapsed() { return timer.acc + (timer.running ? Date.now() - timer.startAt : 0); }
  function updateTimerUI() {
    const t = fmtTimer(timerElapsed());
    timerMini.textContent = t;
    timerClock.textContent = t;
    timerBar.hidden = !timer.visible;
    el('btnTimer').classList.toggle('on', timer.running || timer.visible);
    timerToggle.textContent = timer.running ? '일시정지' : (timerElapsed() > 0 ? '계속' : '시작');
  }
  function startTimer() {
    if (timer.running) return;
    timer.running = true;
    timer.startAt = Date.now();
    clearInterval(timer.iv);
    timer.iv = setInterval(updateTimerUI, 250);
    updateTimerUI();
  }
  function pauseTimer() {
    if (!timer.running) return;
    timer.acc += Date.now() - timer.startAt;
    timer.running = false;
    clearInterval(timer.iv);
    timer.iv = null;
    updateTimerUI();
  }
  function resetTimer() {
    pauseTimer();
    timer.acc = 0;
    updateTimerUI();
  }
  function toggleTimerBar(force) {
    timer.visible = force != null ? force : !timer.visible;
    updateTimerUI();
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
    } catch (e) { toast(e.message || '촬영에 실패했어', 1600); return; }
    renderAttachments();
    updateSendBtn();
    openCrop(pendingImages.length - 1);
    toast('촬영했어 · 문제 부분만 잘라줘', 1700);
  }

  /* ───────────────────────── 계산기 · 재무계산 ───────────────────────── */
  let calcMem = 0;
  let calcLast = 0;
  let finTab = 'pv';
  const finValues = {};
  const FIN_FUNCS = [
    { id: 'pv', label: 'PV 현재가치', resLabel: '현재가치 PV', formula: 'PV = FV ÷ (1 + r)^n',
      fields: [{ k: 'fv', label: '미래가치 FV', ph: '1100000' }, { k: 'r', label: '할인율 r (%)', ph: '5' }, { k: 'n', label: '기간 n', ph: '3' }],
      calc: v => v.fv / Math.pow(1 + v.r / 100, v.n), out: r => fmtCalcNum(r) },
    { id: 'fv', label: 'FV 미래가치', resLabel: '미래가치 FV', formula: 'FV = PV × (1 + r)^n',
      fields: [{ k: 'pv', label: '현재가치 PV', ph: '1000000' }, { k: 'r', label: '이자율 r (%)', ph: '5' }, { k: 'n', label: '기간 n', ph: '3' }],
      calc: v => v.pv * Math.pow(1 + v.r / 100, v.n), out: r => fmtCalcNum(r) },
    { id: 'pva', label: '연금현가', resLabel: '연금 현재가치 PV', formula: 'PV = PMT × [1 − (1 + r)^−n] ÷ r',
      fields: [{ k: 'pmt', label: '기간당 PMT', ph: '100000' }, { k: 'r', label: '할인율 r (%)', ph: '6' }, { k: 'n', label: '기간 n', ph: '5' }],
      calc: v => v.r === 0 ? v.pmt * v.n : v.pmt * (1 - Math.pow(1 + v.r / 100, -v.n)) / (v.r / 100),
      out: (r, v) => fmtCalcNum(r) + (v.r !== 0 ? '  (계수 ' + ((1 - Math.pow(1 + v.r / 100, -v.n)) / (v.r / 100)).toFixed(4) + ')' : '') },
    { id: 'wacc', label: 'WACC', resLabel: 'WACC', formula: 'WACC = (E/V)·Re + (D/V)·Rd·(1 − t), V = E + D',
      fields: [{ k: 'e', label: '자기자본 E', ph: '600' }, { k: 'd', label: '부채 D', ph: '400' }, { k: 're', label: '자기자본비용 Re (%)', ph: '12' }, { k: 'rd', label: '부채비용 Rd (%)', ph: '6' }, { k: 't', label: '법인세율 t (%)', ph: '25' }],
      calc: v => { const V = v.e + v.d; if (!(V > 0)) return NaN; return (v.e / V) * v.re + (v.d / V) * v.rd * (1 - v.t / 100); },
      out: r => (Number.isFinite(r) ? r.toFixed(4) + ' %' : '—') },
    { id: 'capm', label: 'CAPM', resLabel: '자기자본비용 Re', formula: 'Re = Rf + β × (Rm − Rf)',
      fields: [{ k: 'rf', label: '무위험수익률 Rf (%)', ph: '3' }, { k: 'b', label: '베타 β', ph: '1.2' }, { k: 'rm', label: '시장수익률 Rm (%)', ph: '9' }],
      calc: v => v.rf + v.b * (v.rm - v.rf), out: r => (Number.isFinite(r) ? r.toFixed(4) + ' %' : '—') },
  ];
  function fmtCalcNum(v) {
    if (!Number.isFinite(v)) return '—';
    const t = Number(v.toPrecision(12));
    const a = Math.abs(t);
    const frac = a >= 1e6 ? 2 : (a >= 1000 ? 4 : 6);
    return t.toLocaleString('ko-KR', { maximumFractionDigits: frac });
  }
  // 안전한 사칙연산 파서 (eval 사용 안 함): + - * / ^ ( ) %(postfix, x% = x/100)
  function calcEval(src) {
    const s = String(src == null ? '' : src)
      .replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/,/g, '').replace(/\s+/g, '');
    if (!s) return null;
    let i = 0;
    function parseExpr() {
      let v = parseTerm();
      while (i < s.length) {
        if (s[i] === '+') { i++; v += parseTerm(); }
        else if (s[i] === '-') { i++; v -= parseTerm(); }
        else break;
      }
      return v;
    }
    function parseTerm() {
      let v = parsePow();
      while (i < s.length) {
        if (s[i] === '*') { i++; v *= parsePow(); }
        else if (s[i] === '/') { i++; const d = parsePow(); v = v / d; }
        else break;
      }
      return v;
    }
    function parsePow() {
      let v = parseUnary();
      if (i < s.length && s[i] === '^') { i++; const e = parsePow(); v = Math.pow(v, e); }
      return v;
    }
    function parseUnary() {
      if (s[i] === '-') { i++; return -parseUnary(); }
      if (s[i] === '+') { i++; return parseUnary(); }
      return parsePost();
    }
    function parsePost() {
      let v = parsePrimary();
      while (i < s.length && s[i] === '%') { i++; v = v / 100; }
      return v;
    }
    function parsePrimary() {
      if (s[i] === '(') {
        i++;
        const v = parseExpr();
        if (s[i] !== ')') throw new Error('괄호 닫힘 없음');
        i++;
        return v;
      }
      const m = /^(\d+(?:\.\d*)?|\.\d+)/.exec(s.slice(i));
      if (!m) throw new Error('식 오류');
      i += m[0].length;
      return parseFloat(m[0]);
    }
    const v = parseExpr();
    if (i < s.length) throw new Error('식 오류');
    if (!Number.isFinite(v)) throw new Error('계산 불가');
    return v;
  }
  function calcDisplay() {
    const expr = el('calcExpr').value.trim();
    const out = el('calcResult');
    if (!expr) { out.textContent = '0'; calcLast = 0; return; }
    try {
      const v = calcEval(expr);
      if (v == null) { out.textContent = '0'; calcLast = 0; return; }
      calcLast = v;
      out.textContent = fmtCalcNum(v);
    } catch (e) {
      out.textContent = '…';
    }
  }
  function updateCalcMem() { const m = el('calcMem'); if (m) m.hidden = calcMem === 0; }
  function calcKey(k) {
    const inp = el('calcExpr');
    let v = inp.value;
    if (k === 'C') { inp.value = ''; el('calcResult').textContent = '0'; calcLast = 0; updateCalcMem(); return; }
    if (k === 'back') { inp.value = v.slice(0, -1); calcDisplay(); return; }
    if (k === '=') {
      try {
        const r = calcEval(v);
        if (r != null) {
          calcLast = r;
          inp.value = String(Number(r.toPrecision(12)));
          el('calcResult').textContent = fmtCalcNum(r);
        }
      } catch (e) { toast('식을 확인해줘', 1400); }
      return;
    }
    if (k === 'MC') { calcMem = 0; updateCalcMem(); toast('메모리 지움', 1100); return; }
    if (k === 'MR') { inp.value = v + String(Number(calcMem.toPrecision(12))); calcDisplay(); return; }
    if (k === 'M+') { calcMem += calcLast; updateCalcMem(); toast('M+ → ' + fmtCalcNum(calcMem), 1200); return; }
    if (k === 'M-') { calcMem -= calcLast; updateCalcMem(); toast('M− → ' + fmtCalcNum(calcMem), 1200); return; }
    inp.value = v + k;
    calcDisplay();
  }
  function renderFinTabs() {
    el('finTabs').innerHTML = FIN_FUNCS.map(f =>
      `<button class="fin-tab${f.id === finTab ? ' active' : ''}" type="button" data-fintab="${f.id}">${esc(f.label)}</button>`
    ).join('');
  }
  function computeFin() {
    const f = FIN_FUNCS.find(x => x.id === finTab);
    if (!f) return;
    const v = {};
    let filled = 0;
    el('finBody').querySelectorAll('[data-fink]').forEach(inp => {
      const raw = inp.value.trim();
      v[inp.dataset.fink] = raw === '' ? NaN : Number(raw);
      if (Number.isFinite(v[inp.dataset.fink])) filled++;
    });
    const out = el('finOut');
    if (!out) return;
    if (filled < f.fields.length) { out.textContent = '—'; return; }
    out.textContent = f.out(f.calc(v), v);
  }
  function renderFinBody() {
    const f = FIN_FUNCS.find(x => x.id === finTab) || FIN_FUNCS[0];
    const vals = finValues[f.id] || (finValues[f.id] = {});
    el('finBody').innerHTML =
      `<div class="fin-formula">${esc(f.formula)}</div>` +
      `<div class="fin-fields">` +
        f.fields.map(fd =>
          `<div class="fin-field"><label for="fin_${fd.k}">${esc(fd.label)}</label>` +
          `<input id="fin_${fd.k}" data-fink="${fd.k}" type="number" inputmode="decimal" step="any" placeholder="${esc(fd.ph || '')}" value="${esc(vals[fd.k] || '')}"></div>`
        ).join('') +
      `</div>` +
      `<div class="fin-result"><span>${esc(f.resLabel || '결과')}</span><b id="finOut">—</b></div>`;
    computeFin();
  }
  function openCalc() {
    el('calcExpr').value = '';
    el('calcResult').textContent = '0';
    calcLast = 0;
    updateCalcMem();
    renderFinTabs();
    renderFinBody();
    calcModal.hidden = false;
  }
  function closeCalc() { calcModal.hidden = true; }

  /* ───────────────────────── 공식·기준서 (오프라인) ───────────────────────── */
  let cheatTab = null;
  function renderCheat() {
    const data = (window.CPA_DATA && window.CPA_DATA.cheatsheet) || [];
    if (!data.length) {
      el('cheatTabs').innerHTML = '';
      el('cheatBody').innerHTML = '<p class="hint">공식 데이터를 불러오지 못했어</p>';
      return;
    }
    if (!cheatTab || !data.some(d => d.id === cheatTab)) cheatTab = data[0].id;
    el('cheatTabs').innerHTML = data.map(d =>
      `<button class="cheat-tab${d.id === cheatTab ? ' active' : ''}" type="button" role="tab" aria-selected="${d.id === cheatTab ? 'true' : 'false'}" data-cheattab="${d.id}">${esc(d.label)}</button>`
    ).join('');
    const cur = data.find(d => d.id === cheatTab);
    el('cheatBody').innerHTML = cur.groups.map(g =>
      `<div class="cheat-group"><div class="cheat-group-title">${esc(g.title)}</div>` +
        g.items.map(it =>
          `<div class="cheat-item"><b>${esc(it.t)}</b><div class="cheat-f">${esc(it.f)}</div>${it.d ? `<p>${esc(it.d)}</p>` : ''}</div>`
        ).join('') +
      `</div>`
    ).join('') +
    `<p class="cheat-foot">오프라인 빠른 참고용 요약 (${esc((window.CPA_DATA && window.CPA_DATA.updated) || '')} 기준) · 토큰 0<br>최신 기준서 원문은 기획재정부·한국회계기준원·한국공인회계사회에서 꼭 확인해줘.</p>`;
    el('cheatBody').scrollTop = 0;
  }
  function openCheat() { cheatModal.hidden = false; renderCheat(); }
  function closeCheat() { cheatModal.hidden = true; }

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
      ? ['claude-opus-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5']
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
    aMsg.compare = { model: modelB, content: '', reasoning: '', usage: null, effort: settings.effort, pending: true, error: null, ts: Date.now() };
    saveChats();
    renderComparePick(aMsg);
    renderCompareCols(aMsg);
    const api = buildApiMessages(chat, idx);
    const tmp = { content: '', reasoning: '', usage: null, finish: null, model: modelB };
    const update = () => {
      if (!cmp || cmp.msgId !== msgId || cmp.modelB !== modelB || ctrl.signal.aborted) return;
      aMsg.compare.content = tmp.content;
      aMsg.compare.reasoning = tmp.reasoning;
      aMsg.compare.usage = tmp.usage;
      renderCompareCols(aMsg);
    };
    try {
      const url = normalizeBase() + '/chat/completions';
      const payload = { model: modelB, messages: api, stream: true };
      if (settings.noUsageModels.indexOf(modelB) === -1) payload.stream_options = { include_usage: true };
      const wantEffort = settings.effort && settings.effort !== 'none' &&
        (isReasoningModel(modelB) || settings.effortAll) &&
        settings.noEffortModels.indexOf(modelB) === -1;
      if (wantEffort) payload.reasoning_effort = settings.effort;
      const mt = parseInt(settings.maxTokens, 10);
      if (Number.isFinite(mt) && mt > 0) payload.max_tokens = mt;
      const res = await fetchWithRetry(url, payload, ctrl.signal, modelB);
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
        if (data && data.usage) tmp.usage = makeUsage(data.usage, modelB);
        if (!tmp.content && !tmp.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      } else {
        await readStream(res, tmp, update);
        if (!tmp.content && !tmp.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      }
      aMsg.compare.content = tmp.content;
      aMsg.compare.reasoning = tmp.reasoning;
      aMsg.compare.usage = tmp.usage;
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
        ['model', 'effort', 'subject', 'customModels', 'maxTokens', 'effortAll', 'autoModel', 'noEffortModels', 'noUsageModels', 'theme', 'fontSize', 'mode', 'baseUrl', 'enhance'].forEach(k => {
          if (inS[k] !== undefined) settings[k] = inS[k];
        });
        if (inS.apiKey && !keepKey) settings.apiKey = inS.apiKey;
        settings.apiKey = settings.apiKey || keepKey || '';
        if (!Array.isArray(settings.customModels)) settings.customModels = [];
        if (!Array.isArray(settings.noEffortModels)) settings.noEffortModels = [];
        if (!Array.isArray(settings.noUsageModels)) settings.noUsageModels = [];
        if (settings.theme !== 'dark' && settings.theme !== 'system') settings.theme = 'light';
        if (['small', 'normal', 'large'].indexOf(settings.fontSize) === -1) settings.fontSize = 'normal';
        if (settings.mode !== 'grade' && settings.mode !== 'hint') settings.mode = '';
        if (ENHANCE_MODES.indexOf(settings.enhance) === -1) settings.enhance = 'auto';
      }
      if (!currentId || !chats.some(c => c.id === currentId)) {
        currentId = chats.length ? chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id : null;
      }
      saveChats(); saveBookmarks(); saveUsage(); saveSettings();
      applyTheme(); renderChips(); renderSubject(); renderModes(); renderAll(); renderCostUI(); updateBmCount(); renderDisplaySettings();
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
    effortSelect.addEventListener('change', () => {
      settings.effort = effortSelect.value;
      saveSettings();
    });

    // 풀이 모드 칩 (내 풀이 채점 / 힌트만)
    modeChipsEl.addEventListener('click', (e) => {
      const b = e.target.closest('.mode-chip');
      if (!b) return;
      toggleMode(b.dataset.mode);
    });

    // 풀이 타이머
    el('btnTimer').addEventListener('click', () => toggleTimerBar());
    timerToggle.addEventListener('click', () => { if (timer.running) pauseTimer(); else startTimer(); });
    el('timerReset').addEventListener('click', resetTimer);

    // 도구 (모드바 + 드로어)
    el('btnCalc').addEventListener('click', openCalc);
    el('btnCheat').addEventListener('click', openCheat);
    el('dtoolCalc').addEventListener('click', () => { closeDrawer(); openCalc(); });
    el('dtoolCheat').addEventListener('click', () => { closeDrawer(); openCheat(); });
    el('dtoolFlash').addEventListener('click', openFlashcards);
    el('dtoolTimer').addEventListener('click', () => { closeDrawer(); toggleTimerBar(true); });
    el('dtoolExport').addEventListener('click', () => { closeDrawer(); exportBookmarksHtml(); });

    // 음성 질문
    el('btnMic').addEventListener('click', toggleVoice);

    // 입력
    inputEl.addEventListener('input', () => { autoGrow(); updateSendBtn(); });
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
        return;
      }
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

    // 메시지 영역: 복사·다시 풀기·북마크·재시도·사진 확대·후속 질문·2모델 비교
    messagesEl.addEventListener('click', (e) => {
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
      setSubject(b.dataset.subject || 'calc');
      inputEl.value = b.dataset.text || '';
      autoGrow();
      updateSendBtn();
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
        else if (c.dataset.close === 'calc') closeCalc();
        else if (c.dataset.close === 'cheat') closeCheat();
        else if (c.dataset.close === 'flash') closeFlashcards();
        else if (c.dataset.close === 'compare') closeCompare();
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
      if (!flashModal.hidden) { closeFlashcards(); return; }
      if (!calcModal.hidden) { closeCalc(); return; }
      if (!cheatModal.hidden) { closeCheat(); return; }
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
      if (settings.model === id) settings.model = 'gpt-6.2-sol';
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
      saveChats();
      renderAll();
      toast('대화 기록을 모두 지웠어');
    });

    // 계산기
    calcModal.addEventListener('click', (e) => {
      const k = e.target.closest('[data-ck]');
      if (k) calcKey(k.dataset.ck);
    });
    el('calcExpr').addEventListener('input', calcDisplay);
    el('calcExpr').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); calcKey('='); }
    });
    el('finTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-fintab]');
      if (!b) return;
      finTab = b.dataset.fintab;
      renderFinTabs();
      renderFinBody();
    });
    el('finBody').addEventListener('input', (e) => {
      const inp = e.target.closest('[data-fink]');
      if (!inp) return;
      const f = FIN_FUNCS.find(x => x.id === finTab);
      if (!f) return;
      const vals = finValues[f.id] || (finValues[f.id] = {});
      vals[inp.dataset.fink] = inp.value;
      computeFin();
    });

    // 공식·기준서
    el('cheatTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cheattab]');
      if (!b) return;
      cheatTab = b.dataset.cheattab;
      renderCheat();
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
    updateTimerUI();
    closeLiveCamera();
    if (chats.length) scrollBottom(true);
    registerSW();
    // 진단·테스트용
    window.__cpa = {
      version: APP_VERSION,
      renderMarkdown: renderMarkdown,
      state: () => ({ settings: settings, chats: chats, currentId: currentId, bookmarks: bookmarks, usage: usageLog }),
      cropState: () => crop ? { rect: Object.assign({}, crop.rect), dispW: crop.dispW, dispH: crop.dispH, iw: crop.iw, ih: crop.ih } : null,
      calcEval: calcEval,
      timer: () => ({ running: timer.running, visible: timer.visible, elapsed: timerElapsed() }),
      dueCount: dueCount,
      enhanceDocumentImage: enhanceDocumentImage,
      enhanceImageData: enhanceImageData,
      pending: () => pendingImages.map(it => ({ id: it.id, mode: it.mode, rot: it.rot, width: it.width, height: it.height, ms: it.ms, url: it.url, base: it.base })),
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

/* CPA 풀이 — 초경량 CPA 문제 풀이 AI 채팅 PWA
 * - API 키는 이 브라우저의 localStorage에만 저장한다 (코드·저장소에 하드코딩 없음).
 * - OpenAI 호환 /chat/completions (기본: OpenLux) 스트리밍 SSE + 비스트리밍 폴백.
 */
(function () {
  'use strict';

  /* ───────────────────────── 상수 ───────────────────────── */
  const APP_VERSION = '1.1.0';
  const LS_SETTINGS = 'cpaStudy.settings.v1';
  const LS_CHATS = 'cpaStudy.chats.v1';
  const LS_CURRENT = 'cpaStudy.current.v1';
  const LS_BOOKMARKS = 'cpaStudy.bookmarks.v1';
  const DEFAULT_BASE = 'https://api.openlux.ai/v1';
  const HISTORY_LIMIT = 16;      // 문맥으로 보낼 최근 메시지 수
  const MAX_IMAGES = 3;          // 메시지당 첨부 사진 수
  const MAX_IMAGE_SIDE = 1280;   // 사진 리사이즈 최대 변
  const CROP_QUALITY = 0.85;     // 잘라낸 사진 JPEG 품질
  const CACHE_RATE = 0.1;        // 캐시 토큰은 입력가의 10%로 추정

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
  function loadBookmarks() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_BOOKMARKS) || '[]');
      return Array.isArray(a) ? a.filter(b => b && typeof b === 'object' && b.id && b.messageId) : [];
    } catch (e) { return []; }
  }
  let bookmarks = loadBookmarks();
  function saveBookmarks() {
    try { localStorage.setItem(LS_BOOKMARKS, JSON.stringify(bookmarks)); return true; }
    catch (e) { toast('북마크를 저장하지 못했어 (저장 공간 부족)'); return false; }
  }
  function isBookmarked(messageId) { return bookmarks.some(b => b.messageId === messageId); }

  let streaming = null;       // { chatId, msgId, ctrl }
  let pendingImages = [];     // dataURL[]
  let stickBottom = true;
  let toastTimer = null;
  let lastStreamSave = 0;
  let deferredInstall = null;
  let stopStreamFn = null;
  let drawerTab = 'chats';    // 'chats' | 'bookmarks'
  let bmFilter = 'all';       // 'all' | 'calc' | 'audit' | 'free'
  let bmDetailId = null;
  let crop = null;            // 사진 자르기 상태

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
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      t.replaceWith(wrap);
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

  function buildApiMessages(chat) {
    const msgs = [];
    const sys = SYSTEM_PROMPTS[settings.subject] || '';
    if (sys) msgs.push({ role: 'system', content: sys });
    const history = chat.messages.filter(m => !m.error && (m.content || (m.images && m.images.length)));
    const slice = history.slice(-HISTORY_LIMIT);
    for (const m of slice) {
      if (m.role === 'user') {
        if (m.images && m.images.length) {
          const parts = [];
          if (m.content) parts.push({ type: 'text', text: m.content });
          for (const url of m.images) parts.push({ type: 'image_url', image_url: { url: url } });
          msgs.push({ role: 'user', content: parts });
        } else {
          msgs.push({ role: 'user', content: m.content });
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
    return `<div class="msg user" data-id="${esc(m.id)}"><div class="bubble">` +
      (imgs ? `<div class="bubble-images">${imgs}</div>` : '') +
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

  function assistantHTML(m, isStreaming) {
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
      body += `<div class="msg-error" style="background:#fff7e6;color:#8a6414">중단됨${m.content ? ' · 여기까지 받은 내용은 저장돼 있어' : ''}</div>`;
    }
    if (m.error) {
      body += `<div class="msg-error">${esc(m.error)}${m.canRetry ? '<br><button class="retry-btn" data-retry="' + esc(m.id) + '">다시 시도</button>' : ''}</div>`;
    }
    if (m.finish === 'length' && !m.error) {
      body += `<div class="msg-error" style="background:#fff7e6;color:#8a6414">최대 토큰에 걸려 답변이 잘렸어. 설정의 최대 토큰을 비우거나 늘려줘.</div>`;
    }
    const hasFoot = !!(m.content || m.usage);
    let foot = '';
    if (hasFoot) {
      const on = isBookmarked(m.id);
      let actions = '';
      if (!isStreaming) {
        actions += `<button class="foot-btn regen-btn" data-regen="${esc(m.id)}" title="지금 선택한 모델·추론으로 다시 풀기" aria-label="다시 풀기">↻ 다시 풀기</button>`;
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
    if (chat) {
      const c = chatCost(chat);
      if (c != null && c > 0) meta += ' · 이 대화 ≈ ' + fmtUsd(c);
    }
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
      messagesEl.innerHTML = chat.messages.map(m =>
        m.role === 'user' ? userHTML(m) : assistantHTML(m, !!(streaming && streaming.chatId === chat.id && streaming.msgId === m.id))
      ).join('');
      fitDisplayMath(messagesEl);
    }
    renderChips();
    renderSubject();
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
    if (!pendingImages.length) { attachRow.hidden = true; attachRow.innerHTML = ''; return; }
    attachRow.hidden = false;
    attachRow.innerHTML = pendingImages.map((u, i) =>
      `<div class="attach-item"><img src="${u}" alt="첨부 ${i + 1}" data-crop="${i}" title="눌러서 문제 부분만 자르기">` +
      `<button class="att-crop" type="button" data-crop="${i}" aria-label="자르기" title="자르기"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 2v16h16M2 6h16v16"/></svg></button>` +
      `<button class="att-rm" type="button" data-rm="${i}" aria-label="사진 빼기">✕</button></div>`
    ).join('');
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

  async function fileToCompressedDataURL(file) {
    if (!file || !/^image\//.test(file.type || '')) throw new Error('이미지 파일만 넣을 수 있어');
    if (file.size > 25 * 1024 * 1024) throw new Error('사진이 너무 커 (최대 25MB)');
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const w0 = img.naturalWidth || img.width;
      const h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) throw new Error('사진 크기를 읽지 못했어');
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w0, h0));
      // 이미 작은 PNG/JPEG/WebP는 원본 그대로 (글자 선명하게)
      if (scale === 1 && file.size <= 500 * 1024 && /^image\/(png|jpeg|webp)$/.test(file.type)) {
        return await blobToDataURL(file);
      }
      const w = Math.max(1, Math.round(w0 * scale));
      const h = Math.max(1, Math.round(h0 * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const q = file.type === 'image/png' ? 0.88 : 0.82;
      const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', q));
      if (!blob) throw new Error('사진 변환에 실패했어');
      return await blobToDataURL(blob);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function addImageFiles(fileList) {
    const files = Array.from(fileList || []);
    const room = MAX_IMAGES - pendingImages.length;
    if (room <= 0) { toast('사진은 한 번에 최대 ' + MAX_IMAGES + '장까지'); return; }
    if (files.length > room) toast('사진은 최대 ' + MAX_IMAGES + '장까지라 ' + room + '장만 넣었어');
    for (const f of files.slice(0, room)) {
      try {
        const dataUrl = await fileToCompressedDataURL(f);
        pendingImages.push(dataUrl);
      } catch (e) {
        toast(e.message || '사진을 넣지 못했어');
      }
    }
    renderAttachments();
    updateSendBtn();
  }

  /* ───────────────────────── 사진 자르기 (문제 영역만) ───────────────────────── */
  function openCrop(idx) {
    const src = pendingImages[idx];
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
    pendingImages[idx] = dataUrl;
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

  async function readStream(res, asst, chat) {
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
        updateStreamingMessage(chat, asst, false);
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
        await readStream(res, asst, chat);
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
      saveChats();
      updateSendBtn();
      renderAll();
      scrollBottom(false);
    }
  }

  async function sendCurrent() {
    if (streaming) return;
    const text = inputEl.value.trim();
    const images = pendingImages.slice();
    if (!text && !images.length) return;
    if (!settings.apiKey || !settings.apiKey.trim()) {
      toast('설정에서 API 키를 먼저 넣어줘');
      openSettings();
      return;
    }
    const chat = ensureChat();
    const userMsg = { id: uid(), role: 'user', content: text, images: images, ts: Date.now() };
    chat.messages.push(userMsg);
    if (!chat.title) chat.title = makeTitle(text, images.length);
    chat.updatedAt = Date.now();

    const apiMessages = buildApiMessages(chat);

    inputEl.value = '';
    autoGrow();
    pendingImages = [];
    renderAttachments();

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
      answer: m.content,
      answerPreview: cleanPreview(m.content, 130),
      subject: m.subject || settings.subject || 'free',
      model: m.model || settings.model || '',
      createdAt: Date.now(),
    };
    bookmarks.unshift(b);
    saveBookmarks();
    syncBookmarkButton(msgId);
    updateBmCount();
    toast('⭐ 오답노트에 저장했어', 1500);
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

  function updateBmCount() {
    const c = el('bmCount');
    if (c) c.textContent = bookmarks.length ? ' ' + bookmarks.length : '';
  }

  function openBookmarkDetail(id) {
    const b = bookmarks.find(x => x.id === id);
    if (!b) return;
    bmDetailId = id;
    el('bmDetailBody').innerHTML =
      `<div class="bm-q">` +
        `<span class="bm-tag">${esc(SUBJECT_LABEL[b.subject] || '자유 질문')} · ${esc(b.model || '')} · ${esc(timeLabel(b.createdAt))}</span>` +
        `<div class="bm-qtext">${esc(b.questionPreview || '사진 문제')}</div>` +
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

  function renderBookmarks() {
    bmFiltersEl.querySelectorAll('.bm-filter').forEach(f => f.classList.toggle('active', f.dataset.bmfilter === bmFilter));
    const list = bmFilter === 'all' ? bookmarks.slice() : bookmarks.filter(b => (b.subject || 'free') === bmFilter);
    if (!list.length) {
      bmListEl.innerHTML = '<p class="hint" style="text-align:center;padding:18px 0">' +
        (bookmarks.length ? '이 과목 북마크가 없어' : '답변 밑 ☆을 누르면 여기에 모여') + '</p>';
      return;
    }
    bmListEl.innerHTML = list.map(b =>
      `<div class="chat-item bm-item">` +
        `<button class="ci-main" data-bmopen="${esc(b.id)}">` +
          `<span class="ci-title">${esc(b.questionPreview || '사진 문제')}</span>` +
          `<span class="ci-sub">${esc(SUBJECT_LABEL[b.subject] || '자유 질문')} · ${esc(b.model || '')} · ${esc(timeLabel(b.createdAt))}</span>` +
          `<span class="bm-ans">${esc(b.answerPreview || '')}</span>` +
        `</button>` +
        `<button class="ci-del bm-star" data-bmdel="${esc(b.id)}" aria-label="북마크 해제" title="북마크 해제">★</button>` +
      `</div>`
    ).join('');
  }

  function renderDrawer() {
    drawerEl.querySelectorAll('.dtab').forEach(t => {
      const on = t.dataset.dtab === drawerTab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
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
    const sorted = chats.filter(c => c.messages.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (!sorted.length) {
      chatListEl.innerHTML = '<p class="hint" style="text-align:center;padding:18px 0">저장된 대화가 없어</p>';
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

    // 사진: 카메라(촬영) / 갤러리(다중 선택)
    btnCamera.addEventListener('click', () => cameraInput.click());
    cameraInput.addEventListener('change', () => {
      const files = Array.from(cameraInput.files || []);
      cameraInput.value = '';
      if (files.length) addImageFiles(files);
    });
    btnPhoto.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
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

    // 사진 자르기 오버레이
    cropCanvas.addEventListener('pointerdown', cropPointerDown);
    cropCanvas.addEventListener('pointermove', cropPointerMove);
    cropCanvas.addEventListener('pointerup', cropPointerUp);
    cropCanvas.addEventListener('pointercancel', cropPointerUp);
    el('cropReset').addEventListener('click', cropReset);
    el('cropApply').addEventListener('click', applyCrop);
    el('cropCancel').addEventListener('click', closeCrop);
    el('cropClose').addEventListener('click', closeCrop);

    // 메시지 영역: 복사·다시 풀기·북마크·재시도·사진 확대
    messagesEl.addEventListener('click', (e) => {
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

    // 닫기 (드로어/설정/북마크)
    document.addEventListener('click', (e) => {
      const c = e.target.closest('[data-close]');
      if (!c) return;
      if (c.dataset.close === 'drawer') closeDrawer();
      if (c.dataset.close === 'settings') closeSettings();
      if (c.dataset.close === 'bookmark') closeBookmarkDetail();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!cropModal.hidden) { closeCrop(); return; }
      if (!bookmarkModal.hidden) { closeBookmarkDetail(); return; }
      if (!lightbox.hidden) { lightbox.hidden = true; lightboxImg.src = ''; return; }
      if (!settingsModal.hidden) { closeSettings(); return; }
      if (!drawerEl.hidden) closeDrawer();
    });

    // 드로어 탭·북마크
    drawerEl.querySelectorAll('.dtab').forEach(t => {
      t.addEventListener('click', () => { drawerTab = t.dataset.dtab; renderDrawer(); });
    });
    bmFiltersEl.addEventListener('click', (e) => {
      const f = e.target.closest('.bm-filter');
      if (!f) return;
      bmFilter = f.dataset.bmfilter || 'all';
      renderBookmarks();
    });
    bmListEl.addEventListener('click', (e) => {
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
      navigator.serviceWorker.register('./sw.js').catch(() => { /* ignore */ });
    });
  }

  /* ───────────────────────── 시작 ───────────────────────── */
  function init() {
    chats = chats.filter(c => c.messages && c.messages.length);
    if (!currentId || !chats.some(c => c.id === currentId)) {
      currentId = chats.length ? chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id : null;
    }
    bindEvents();
    renderChips();
    renderSubject();
    renderAll();
    if (chats.length) scrollBottom(true);
    registerSW();
    // 진단·테스트용
    window.__cpa = {
      version: APP_VERSION,
      renderMarkdown: renderMarkdown,
      state: () => ({ settings: settings, chats: chats, currentId: currentId, bookmarks: bookmarks }),
      cropState: () => crop ? { rect: Object.assign({}, crop.rect), dispW: crop.dispW, dispH: crop.dispH, iw: crop.iw, ih: crop.ih } : null,
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

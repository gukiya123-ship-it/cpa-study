/* CPA 풀이 v1.3.1 — GPT 앱 스타일 초경량 AI 채팅 PWA
 * - API 키는 이 브라우저의 localStorage에만 저장한다 (코드·저장소에 하드코딩 없음).
 * - OpenAI 호환 POST {baseUrl}/chat/completions · 스트리밍 SSE + 비스트리밍 폴백.
 * - 시스템 프롬프트 없이(쌩) 질문·사진을 그대로 보낸다.
 */
(function () {
  'use strict';

  /* ───────────────────────── 상수 ───────────────────────── */
  const APP_VERSION = '1.3.1';
  const LS_SETTINGS = 'cpaStudy.settings.v1';
  const LS_CHATS = 'cpaStudy.chats.v1';
  const LS_CURRENT = 'cpaStudy.current.v1';
  const LS_DRAFT = 'cpaStudy.draft.v1';
  const LS_INFLIGHT = 'cpaStudy.draftInflight.v1';
  const LS_MIG = 'cpaStudy.migrated.v130.gptClone';
  const DEFAULT_BASE = 'https://apimaster.ai/v1';
  const HISTORY_LIMIT = 16;
  const MAX_IMAGES = 4;
  const MAX_IMAGE_SIDE = 2048;
  const IMAGE_QUALITY = 0.92;
  const CACHE_RATE = 0.1;
  const APIMASTER_FEE = 1.05;
  const DRAFT_DB = 'cpaStudyDraftDB';
  const DRAFT_STORE = 'kv';
  const SENT_IMG_STORE = 'sentImages';

  const MODELS = [
    { id: 'gpt-6.3-astra', hint: '기본 · 최고 품질' },
    { id: 'gpt-6.2-sol', hint: '가성비 · 빠름' },
  ];
  const EFFORTS = ['light', 'medium', 'high', 'xhigh'];
  // APIMaster gpt-6.3-astra는 reasoning_effort "light"를 400으로 거부해서 실제 전송은 low로 매핑
  function apiEffort(e) { return e === 'light' ? 'low' : e; }
  const PRICES = {
    'gpt-6.3-astra': [0.4172, 2.0860], // USD / 1M 토큰 (입력, 출력) — 공개 단가
    'gpt-6.2-sol': [0.1073, 0.5366],
  };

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
      try { req = indexedDB.open(DRAFT_DB, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DRAFT_STORE)) db.createObjectStore(DRAFT_STORE);
        if (!db.objectStoreNames.contains(SENT_IMG_STORE)) db.createObjectStore(SENT_IMG_STORE);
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
      baseUrl: DEFAULT_BASE,
      model: 'gpt-6.3-astra',
      effort: 'light',
      theme: 'dark',
      noEffortModels: [],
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

  // 사진은 IndexedDB에만 저장하고 localStorage에는 개수만 남긴다 (용량 초과 방지)
  // 한번 IDB에 넣은 사진은 다시 쓰지 않는다 (스트리밍 중 1.5초마다 수 MB를 다시 쓰던 문제 방지)
  const imgSaved = new Set();
  let quotaWarned = false;
  function saveChats() {
    for (const c of chats) {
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
    try {
      localStorage.setItem(LS_CHATS, JSON.stringify(chats, (k, v) => (k === 'images' ? undefined : v)));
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
    return t.length > 28 ? t.slice(0, 28) + '…' : t;
  }
  function cleanPreview(s, n) {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  /* ───────────────────────── 초안 · 임시저장 ───────────────────────── */
  let pendingImages = [];   // [{id, url, width, height}]
  let inFlight = null;      // {userMsgId, asstId, chatId, text, items, committed}
  let imgBusy = 0;

  function saveDraft(text) {
    try { localStorage.setItem(LS_DRAFT, text || ''); } catch (e) { /* ignore */ }
  }
  function readDraft() {
    try { return localStorage.getItem(LS_DRAFT) || ''; } catch (e) { return ''; }
  }
  function persistPendingNow() {
    try { idbPut(DRAFT_STORE, 'pendingImages', pendingImages.map(p => ({ id: p.id, url: p.url, width: p.width, height: p.height }))); } catch (e) { /* ignore */ }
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

  function priceFor(model) { return PRICES[model] || null; }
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
      cost = (uncached * price[0] + cached * price[0] * CACHE_RATE + completion * price[1]) / 1e6 * APIMASTER_FEE;
    }
    return { prompt, cached, completion, reasoning, total, cost };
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

  function buildApiMessages(chat) {
    const msgs = [];
    const source = chat.messages.filter(m => !m.error && ((m.content && String(m.content).trim()) || (m.images && m.images.length)));
    const slice = source.slice(-HISTORY_LIMIT);
    // 16개 경계가 assistant 메시지 중간에 걸리면 문맥이 assistant로 시작할 수 있어 user부터 시작하도록 맞춘다
    while (slice.length && slice[0].role !== 'user') slice.shift();
    for (const m of slice) {
      if (m.role === 'user') {
        const text = m.content || '';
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

  async function fetchWithRetry(url, payload, signal, model, state) {
    const p = Object.assign({}, payload);
    for (let attempt = 0; attempt < 4; attempt++) {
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
        throw new ApiError(0, 'NETWORK', (e && e.message) || '');
      }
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
      if (changed) continue;

      // 서버 일시 오류·한도 초과는 잠깐 기다렸다 한 번 더
      if ((res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < 2) {
        await sleep(res.status === 429 ? 2500 : 1200 * (attempt + 1), signal);
        continue;
      }
      throw new ApiError(res.status, msg, errText);
    }
    throw new ApiError(400, '요청을 처리하지 못했어');
  }

  function describeError(err) {
    if (err && err.name === 'ApiError') {
      if (err.status === 401 || err.status === 403) return 'API 키가 거부됐어 (HTTP ' + err.status + '). 설정에서 키를 다시 확인해줘.';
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

  async function readStream(res, asst, onDelta) {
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
      if (choice.finish_reason) asst.finish = choice.finish_reason;
    };

    try {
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
        if (now - lastRender > 80) {
          lastRender = now;
          if (onDelta) onDelta(asst);
        }
      }
      buf += dec.decode();
      if (buf.trim()) handleLine(buf);
    } catch (e) {
      try { const cp = reader.cancel(); if (cp && cp.catch) cp.catch(() => {}); } catch (x) { /* ignore */ }
      throw e;
    }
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
    // 질문·사진을 입력창에 그대로 복원
    inputEl.value = f.text || '';
    autoGrow();
    pendingImages = (f.items || []).slice();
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
    const state = {};
    const wantEffort = asst.effort && asst.effort !== 'none' && settings.noEffortModels.indexOf(model) === -1;
    const payload = {
      model: model,
      messages: buildApiMessages(chat),
      stream: true,
      stream_options: { include_usage: true },
    };
    if (wantEffort) payload.reasoning_effort = apiEffort(asst.effort);

    try {
      const res = await fetchWithRetry(url, payload, ctrl.signal, model, state);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.indexOf('json') !== -1) {
        const data = await res.json();
        if (data && data.error) throw new ApiError(0, String((data.error && data.error.message) || JSON.stringify(data.error)));
        const choice = data && data.choices && data.choices[0];
        const msg = (choice && (choice.message || choice.delta)) || {};
        if (typeof msg.reasoning_content === 'string') asst.reasoning += msg.reasoning_content;
        else if (typeof msg.reasoning === 'string') asst.reasoning += msg.reasoning;
        if (typeof msg.content === 'string') asst.content += msg.content;
        else if (Array.isArray(msg.content)) asst.content += msg.content.map(p => (p && p.text) || '').join('');
        asst.finish = (choice && choice.finish_reason) || null;
        if (data && data.usage) asst.usage = makeUsage(data.usage, model);
        if (data && data.apimaster_billing) asst.billing = mergeBilling(asst.billing, data.apimaster_billing);
        if (asst.content || asst.reasoning) commitInFlightSend();
      } else {
        await readStream(res, asst, () => {
          if (asst.content || asst.reasoning) commitInFlightSend();
          updateStreamingMessage(chat, asst, false);
        });
        if (asst.content || asst.reasoning) commitInFlightSend();
      }
      if (!asst.content && !asst.reasoning) throw new ApiError(0, '빈 응답을 받았어');
      // 생각 과정만 오고 본문이 없이 끝난 경우: 그냥 두면 답이 없는 화면이 되니 오류·다시 시도로 표시
      if (!asst.content) { asst.error = '본문 없이 생각 과정만 받고 끝났어. 다시 시도해줘.'; asst.canRetry = true; }
      if (state.effortDropped) asst.note = '이 모델은 추론 강도 설정을 거부해서 빼고 답했어';
      else if (state.effortFallback) asst.note = '이 모델이 고른 추론 강도를 거부해서 low로 낮춰서 답했어';
    } catch (err) {
      const isAbort = !!(err && err.name === 'AbortError');
      const rb = rollbackInFlightSend(chat, asst, err, isAbort);
      if (rb === true) {
        if (isAbort) toast('중단했어 · 질문과 사진은 입력창에 그대로 있어', 2400);
        else {
          let why = '전송 오류';
          if (err && err.name === 'ApiError') why = err.status ? ('HTTP ' + err.status) : (err.message === 'NETWORK' ? '네트워크 오류' : String(err.message || '오류').slice(0, 40));
          toast('전송 실패(' + why + ') · 질문과 사진은 입력창에 그대로 있어', 2800);
        }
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
    const text = inputEl.value.trim();
    const items = pendingImages.slice();
    const images = items.map(it => it.url);
    if (!text && !images.length) return;
    if (!settings.apiKey || !settings.apiKey.trim()) {
      toast('설정에서 API 키를 먼저 넣어줘');
      openSheet('settings');
      return;
    }
    const prevChat = getCurrentChat();
    const chat = ensureChat();
    const userMsg = { id: uid(), role: 'user', content: text, ts: Date.now() };
    if (images.length) { userMsg.images = images.slice(); userMsg.imgCount = images.length; }
    chat.messages.push(userMsg);
    if (!chat.title) chat.title = makeTitle(text, images.length);
    chat.updatedAt = Date.now();

    inputEl.value = '';
    autoGrow();
    pendingImages = [];
    renderAttachments();
    // 보낸 사진은 IDB 대기 목록에서도 비운다 (안 비우면 앱을 다시 열 때 이미 보낸 사진이 입력창에 되살아난다)
    persistPendingNow();
    updateSendBtn();

    const asst = { id: uid(), role: 'assistant', content: '', reasoning: '', model: settings.model, effort: settings.effort, ts: Date.now(), usage: null, error: null, billing: null };
    inFlight = { userMsgId: userMsg.id, asstId: asst.id, chatId: chat.id, text: text, items: items, committed: false, newChat: !prevChat };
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

  function retryAssistant(msgId) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const chat = getCurrentChat();
    if (!chat) return;
    const idx = chat.messages.findIndex(m => m.id === msgId);
    if (idx < 0) return;
    const failed = chat.messages[idx];
    if (!failed || failed.role !== 'assistant') return;
    const prevUser = chat.messages[idx - 1];
    if (!prevUser || prevUser.role !== 'user') { toast('다시 보낼 질문을 찾지 못했어'); return; }
    chat.messages.splice(idx, 1);
    const asst = { id: uid(), role: 'assistant', content: '', reasoning: '', model: failed.model || settings.model, effort: failed.effort || settings.effort, ts: Date.now(), usage: null, error: null, billing: null };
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
  const messagesEl = el('messages');
  const attachRow = el('attachRow');
  const fileInput = el('fileInput');
  const btnPhoto = el('btnPhoto');
  const inputEl = el('input');
  const btnSend = el('btnSend');
  const drawerEl = el('drawer');
  const chatListEl = el('chatList');
  const drawerNew = el('drawerNew');
  const drawerSettings = el('drawerSettings');
  const drawerTheme = el('drawerTheme');
  const modelSheet = el('modelSheet');
  const modelListEl = el('modelList');
  const effortSeg = el('effortSeg');
  const settingsSheet = el('settingsSheet');
  const setKey = el('setKey');
  const setBase = el('setBase');
  const themeSeg = el('themeSeg');
  const btnClearAll = el('btnClearAll');
  const messageMeta = el('sheetVer');

  function userHTML(m) {
    const imgs = (m.images || []).map((u, i) => `<img src="${esc(u)}" alt="첨부 사진 ${i + 1}">`).join('');
    return `<div class="msg user" data-id="${esc(m.id)}"><div class="bubble">` +
      (imgs ? `<div class="bubble-images">${imgs}</div>` : '') +
      `<div class="bubble-text">${esc(m.content || '')}</div></div></div>`;
  }

  function metaLine(m) {
    const bits = [];
    const u = m.usage;
    if (u) {
      bits.push('입력 ' + fmtInt(u.prompt) + ' · 출력 ' + fmtInt(u.completion));
      if (u.cost != null) bits.push('≈ ' + fmtUsd(u.cost));
    }
    if (m.billing && m.billing.channel_id != null) bits.push('ch#' + m.billing.channel_id);
    if (m.billing && m.billing.total_cost != null) bits.push('실청구 ' + fmtUsd(m.billing.total_cost));
    return bits.length ? `<span class="foot-meta">${esc(bits.join(' · '))}</span>` : '';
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
    if (m.note) body += `<div class="msg-note">${esc(m.note)}</div>`;
    if (m.aborted) body += `<div class="msg-note">중단됨${m.content ? ' · 여기까지 받은 내용은 저장돼 있어' : ''}</div>`;
    if (m.error) {
      body += `<div class="msg-error">${esc(m.error)}${m.canRetry ? '<br><button class="retry-btn" type="button" data-retry="' + esc(m.id) + '">다시 시도</button>' : ''}</div>`;
    }
    if (m.finish === 'length' && !m.error) body += `<div class="msg-note">답변이 길이 제한에 걸려 잘렸어.</div>`;
    const foot = (!isStreaming && (m.content || m.usage))
      ? `<div class="msg-foot">${m.content ? `<button class="foot-btn" type="button" data-copy="${esc(m.id)}">복사</button>` : ''}${metaLine(m)}</div>`
      : '';
    return `<div class="msg assistant" data-id="${esc(m.id)}"><div class="bubble">${body}${foot}</div></div>`;
  }

  function renderAll() {
    const chat = getCurrentChat();
    const isEmpty = !chat || chat.messages.length === 0;
    welcomeEl.hidden = !isEmpty;
    if (isEmpty) {
      messagesEl.innerHTML = '';
    } else {
      const liveId = streaming && streaming.chatId === chat.id ? streaming.msgId : null;
      messagesEl.innerHTML = chat.messages.map(m =>
        m.role === 'user' ? userHTML(m) : assistantHTML(m, !!(liveId && liveId === m.id))
      ).join('');
    }
    messagesEl.hidden = isEmpty;
    topbarEl.hidden = false;
    renderTopbar();
    updateSendBtn();
    renderChatList();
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
    if (streaming) {
      btnSend.classList.add('streaming');
      btnSend.disabled = false;
      btnSend.title = '중단';
      btnSend.setAttribute('aria-label', '중단');
      return;
    }
    btnSend.classList.remove('streaming');
    btnSend.title = '보내기';
    btnSend.setAttribute('aria-label', '보내기');
    btnSend.disabled = !(inputEl.value.trim() || pendingImages.length) || (imgBusy > 0);
  }

  function autoGrow() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 132) + 'px';
  }

  function renderAttachments() {
    if (!pendingImages.length) {
      attachRow.hidden = true;
      attachRow.innerHTML = '';
      return;
    }
    attachRow.hidden = false;
    attachRow.innerHTML = pendingImages.map(p =>
      `<span class="attach-chip" data-att="${esc(p.id)}"><img src="${esc(p.url)}" alt="첨부 사진"><button type="button" data-rmatt="${esc(p.id)}" aria-label="사진 빼기">✕</button></span>`
    ).join('') + (imgBusy > 0 ? '<span class="attach-chip busy"></span>' : '');
  }

  function renderChatList() {
    if (!chats.length) { chatListEl.innerHTML = '<div class="chat-list-empty">아직 대화가 없어</div>'; return; }
    const list = chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    chatListEl.innerHTML = list.map(c =>
      `<div class="chat-item${c.id === currentId ? ' active' : ''}">` +
      `<button class="chat-item-open" type="button" data-chat="${esc(c.id)}">${esc(c.title || '새 대화')}</button>` +
      `<button class="chat-item-del" type="button" data-delchat="${esc(c.id)}" aria-label="대화 삭제">✕</button></div>`
    ).join('');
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
  }

  function renderThemeUI() {
    if (!themeSeg) return;
    themeSeg.querySelectorAll('button[data-theme]').forEach(b => b.classList.toggle('active', b.dataset.theme === settings.theme));
  }
  function applyTheme() {
    const t = settings.theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    const m = el('metaTheme');
    if (m) m.setAttribute('content', t === 'light' ? '#ffffff' : '#000000');
    renderThemeUI();
  }

  function updateHeader() { renderTopbar(); }

  /* ───────────────────────── 시트 · 드로어 ───────────────────────── */
  // 안드로이드 뒤로가기로 드로어·시트를 닫기 위한 히스토리 상태
  let activeOverlay = null;   // 'drawer' | 'model' | 'settings'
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
    else if (name === 'settings') { settingsSheet.hidden = true; persistPendingNow(); }
  }
  function openSheet(name) {
    if (name === 'model') { renderModelSheet(); modelSheet.hidden = false; }
    else if (name === 'settings') {
      setKey.value = settings.apiKey || '';
      setKey.type = 'password';
      el('btnShowKey').textContent = '보기';
      setBase.value = settings.baseUrl || DEFAULT_BASE;
      renderThemeUI();
      settingsSheet.hidden = false;
    }
    overlayShown(name);
  }
  function closeSheet(name) {
    hideOverlay(name);
    overlayHidden(name);
  }
  function openDrawer() { renderChatList(); drawerEl.hidden = false; overlayShown('drawer'); }
  function closeDrawer() { drawerEl.hidden = true; overlayHidden('drawer'); }

  function switchChat(id) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); closeDrawer(); return; }
    if (!chats.some(c => c.id === id)) return;
    currentId = id;
    try { localStorage.setItem(LS_CURRENT, id); } catch (e) { /* ignore */ }
    closeDrawer();
    renderAll();
    scrollBottom(true);
    const c = getCurrentChat();
    hydrateImages(c);
  }
  function newChat() {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    currentId = null;
    try { localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
    closeDrawer();
    renderAll();
    inputEl.focus();
  }
  function deleteChat(id) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const i = chats.findIndex(c => c.id === id);
    if (i < 0) return;
    const c = chats.splice(i, 1)[0];
    for (const m of c.messages) {
      imgSaved.delete(m.id);
      if ((m.images && m.images.length) || m.imgCount > 0) idbDel(SENT_IMG_STORE, m.id);
    }
    if (currentId === id) { currentId = chats.length ? chats.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0].id : null; try { if (currentId) localStorage.setItem(LS_CURRENT, currentId); else localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ } }
    saveChats();
    renderChatList();
    renderAll();
    toast('대화를 삭제했어', 1300);
  }

  /* ───────────────────────── 이벤트 ───────────────────────── */
  function bindEvents() {
    btnMenu.addEventListener('click', openDrawer);
    el('drawer').querySelectorAll('[data-close="drawer"]').forEach(n => n.addEventListener('click', closeDrawer));
    drawerNew.addEventListener('click', newChat);
    drawerSettings.addEventListener('click', () => { drawerEl.hidden = true; openSheet('settings'); });
    window.addEventListener('popstate', () => {
      if (!activeOverlay) return;
      const name = activeOverlay;
      activeOverlay = null;
      overlayPushed = false;
      hideOverlay(name);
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
    btnNew.addEventListener('click', newChat);
    themeSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-theme]');
      if (!b) return;
      settings.theme = b.dataset.theme;
      saveSettings();
      applyTheme();
    });
    setKey.addEventListener('input', () => { settings.apiKey = setKey.value.trim(); saveSettings(); });
    setBase.addEventListener('input', () => { settings.baseUrl = setBase.value.trim() || DEFAULT_BASE; saveSettings(); });
    el('btnShowKey').addEventListener('click', () => {
      const show = setKey.type === 'password';
      setKey.type = show ? 'text' : 'password';
      el('btnShowKey').textContent = show ? '숨기기' : '보기';
    });
    btnClearAll.addEventListener('click', () => {
      if (streaming) { toast('답변 받는 중이야'); return; }
      if (!confirm('대화 기록을 모두 지울까? 되돌릴 수 없어.')) return;
      chats = [];
      currentId = null;
      try { localStorage.removeItem(LS_CHATS); localStorage.removeItem(LS_CURRENT); } catch (e) { /* ignore */ }
      idbClear(SENT_IMG_STORE);
      closeSheet('settings');
      renderAll();
      toast('대화 기록을 지웠어', 1400);
    });

    chatListEl.addEventListener('click', (e) => {
      const del = e.target.closest('[data-delchat]');
      if (del) { deleteChat(del.dataset.delchat); return; }
      const op = e.target.closest('[data-chat]');
      if (op) switchChat(op.dataset.chat);
    });

    messagesEl.addEventListener('click', (e) => {
      const rt = e.target.closest('[data-retry]');
      if (rt) { retryAssistant(rt.dataset.retry); return; }
      const cp = e.target.closest('[data-copy]');
      if (cp) {
        const chat = getCurrentChat();
        const m = chat && chat.messages.find(x => x.id === cp.dataset.copy);
        if (m && m.content) {
          const done = () => toast('복사했어', 1200);
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(m.content).then(done).catch(() => fallbackCopy(m.content, done));
          else fallbackCopy(m.content, done);
        }
      }
    });

    attachRow.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rmatt]');
      if (!rm) return;
      pendingImages = pendingImages.filter(p => p.id !== rm.dataset.rmatt);
      renderAttachments();
      persistPendingNow();
      updateSendBtn();
    });

    fileInput.addEventListener('change', async () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = '';
      if (!files.length) return;
      const room = MAX_IMAGES - pendingImages.length;
      if (room <= 0) { toast('사진은 최대 ' + MAX_IMAGES + '장까지', 1800); return; }
      const take = files.slice(0, room);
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
    });

    btnPhoto.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { clearTimeout(draftTimer); saveDraft(inputEl.value); }
    });
    window.addEventListener('pagehide', () => { clearTimeout(draftTimer); saveDraft(inputEl.value); });
    btnSend.addEventListener('click', stopOrSend);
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
    // 대기 사진 복원
    const p = await idbGet(DRAFT_STORE, 'pendingImages');
    if (Array.isArray(p) && p.length && !pendingImages.length) {
      pendingImages = p.filter(x => x && x.url).map(x => ({ id: x.id || uid(), url: x.url, width: x.width || 0, height: x.height || 0 }));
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
      state: () => ({ settings: settings, chats: chats, currentId: currentId, pending: pendingImages.map(p => ({ id: p.id, width: p.width, height: p.height })), draft: readDraft() }),
      apiEffort: apiEffort,
      processPhoto: processPhoto,
      normalizeBase: normalizeBase,
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

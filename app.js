/* CPA 풀이 v1.3.4 — GPT 앱 스타일 초경량 AI 채팅 PWA
 * - API 키는 이 브라우저의 localStorage에만 저장한다 (코드·저장소에 하드코딩 없음).
 * - OpenAI 호환 POST {baseUrl}/chat/completions · 스트리밍 SSE + 비스트리밍 폴백.
 * - 기본은 시스템 프롬프트 없이(쌩) 질문·사진을 그대로 보낸다. 프로젝트 지침·참고 파일을 직접 넣었을 때만 system 포함.
 */
(function () {
  'use strict';

  /* ───────────────────────── 상수 ───────────────────────── */
  const APP_VERSION = '1.3.4';
  const LS_SETTINGS = 'cpaStudy.settings.v1';
  const LS_CHATS = 'cpaStudy.chats.v1';
  const LS_CURRENT = 'cpaStudy.current.v1';
  const LS_DRAFT = 'cpaStudy.draft.v1';
  const LS_INFLIGHT = 'cpaStudy.draftInflight.v1';
  const LS_MIG = 'cpaStudy.migrated.v130.gptClone';
  const LS_MIG134 = 'cpaStudy.migrated.v134.unorouter';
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
      customInstructions: '', // 맞춤형 지침 (비우면 system 없음)
      calcTool: false,     // 계산 검산 도구(calc) ON/OFF — 기본 OFF(쌩 전송)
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

  // system 컨텍스트: 프로젝트 지침·파일 + (켜져 있고 항목이 있을 때만) 저장된 메모리 + 채팅 기록 참조.
  // 아무것도 없으면 null → system 메시지 없이 쌩 전송.
  async function buildSystemContext(chat) {
    const parts = [];
    // 전역 맞춤형 지침 (비었으면 아무것도 안 넣음)
    const ci = String(settings.customInstructions || '').trim();
    if (ci) parts.push(ci);
    let proj = null;
    if (!chat.temp) {
      proj = await buildProjectSystem(chat);
      if (proj) parts.push(proj);
    }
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
    return parts.length ? parts.join('\n\n') : null;
  }

  async function fetchWithRetry(url, payload, signal, model, state) {
    const p = Object.assign({}, payload);
    for (let attempt = 0; attempt < 4; attempt++) {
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

  async function readStream(res, asst, onDelta, toolAcc) {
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
          const data = await res.json();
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
    let chat;
    if (editingMsgId && prevChat && prevChat.messages.some(m => m.id === editingMsgId)) {
      // 수정 후 다시 보내기: 수정한 메시지와 그 뒤 대화를 걷어내고 새로 시작한다
      const ei = prevChat.messages.findIndex(m => m.id === editingMsgId);
      prevChat.messages.splice(ei);
      chat = prevChat;
      editingMsgId = null;
      renderEditBar();
    } else {
      editingMsgId = null;
      renderEditBar();
      chat = ensureChat();
    }
    const userMsg = { id: uid(), role: 'user', content: text, ts: Date.now() };
    if (images.length) { userMsg.images = images.slice(); userMsg.imgCount = images.length; }
    if (files.length) userMsg.files = files.slice();
    // 무료 로컬 규칙: '기억해 줘: …' / '메모리: …' 명령이면 메모리에 자동 저장 (API 호출 없음) · 임시 채팅에서는 안 함
    if (settings.autoMemory && !tempMode && !chat.temp && text) {
      const cmd = extractMemoryCommand(text);
      if (cmd) {
        const mem = addMemory(cmd, 'auto');
        if (mem) toast('메모리에 저장했어: ' + cmd.slice(0, 36), 2200);
      }
    }
    chat.messages.push(userMsg);
    if (!chat.title) chat.title = makeTitle(text, images.length || files.length);
    chat.updatedAt = Date.now();

    inputEl.value = '';
    autoGrow();
    pendingImages = [];
    pendingFiles = [];
    renderAttachments();
    // 보낸 사진·파일은 IDB 대기 목록에서도 비운다 (안 비우면 앱을 다시 열 때 이미 보낸 첨부가 입력창에 되살아난다)
    persistPendingNow();
    updateSendBtn();

    // 프로젝트에 지정한 기본 모델·추론강도가 있으면 그것으로 보낸다
    const pj = chat.projectId ? getProject(chat.projectId) : null;
    const mdl = (pj && pj.defaultModel) || settings.model;
    const eff = (pj && pj.defaultEffort) || settings.effort;
    const asst = { id: uid(), role: 'assistant', content: '', reasoning: '', model: mdl, effort: eff, ts: Date.now(), usage: null, error: null, billing: null };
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

  // 다시 생성: 같은 질문으로 새 답변. effortOverride 가 있으면 그 추론 강도로 보낸다 (롱프레스 시트)
  function regenerateAssistant(msgId, effortOverride) {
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
    if (speakingId === msgId) { try { speechSynthesis.cancel(); } catch (e) { /* ignore */ } setSpeaking(null); }
    chat.messages.splice(idx);
    const pj = chat.projectId ? getProject(chat.projectId) : null;
    const mdl = (pj && pj.defaultModel) || settings.model;
    const eff = effortOverride || (pj && pj.defaultEffort) || settings.effort;
    const asst = { id: uid(), role: 'assistant', content: '', reasoning: '', model: mdl, effort: eff, ts: Date.now(), usage: null, error: null, billing: null };
    chat.updatedAt = Date.now();
    startAssistant(chat, asst);
  }

  // 답변 지점까지의 대화를 새 대화로 복제해서 이어가기
  function branchFromMessage(msgId) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); return; }
    const src = getCurrentChat();
    if (!src) return;
    const idx = src.messages.findIndex(m => m.id === msgId);
    if (idx < 0 || !src.messages[idx] || src.messages[idx].role !== 'assistant') return;
    if (src.temp) { toast('임시 채팅은 분기할 수 없어', 1600); return; }
    const slice = src.messages.slice(0, idx + 1);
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
    else if (name === 'settings') { settingsSheet.hidden = true; memorySheet.hidden = true; persistPendingNow(); }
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
      settingsSheet.hidden = false;
    } else if (name === 'attach') attachSheet.hidden = false;
    else if (name === 'chatmenu') chatMenuSheet.hidden = false;
    else if (name === 'project') projectSheet.hidden = false;
    else if (name === 'usermenu') userSheet.hidden = false;
    else if (name === 'regen') regenSheet.hidden = false;
    else if (name === 'memory') { renderMemoryUI(); renderMemList(); memorySheet.hidden = false; return; } // 설정 시트 위에 겹쳐 열고 히스토리 상태는 설정 그대로 둔다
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
  function openCrop(index) {
    const p = pendingImages[index];
    if (!p) return;
    cropIdx = index;
    cropRot = 0;
    cropRect = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
    const img = new Image();
    img.onload = () => { cropImg = img; cropModal.hidden = false; drawCrop(); };
    img.onerror = () => toast('사진을 열지 못했어', 1800);
    img.src = p.url;
  }
  function closeCrop() { cropModal.hidden = true; cropIdx = -1; cropImg = null; cropRotCanvas = null; cropDrag = null; }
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
    cropCancelBtn.addEventListener('click', closeCrop);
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
    downloadFile('cpa-study-' + exportStamp() + '.md', lines.join('\n'), 'text/markdown;charset=utf-8');
    toast('Markdown으로 내보냈어', 1600);
  }

  function switchChat(id) {
    if (streaming) { toast('답변 받는 중이야. 먼저 멈춰줘'); closeDrawer(); return; }
    const target = chats.find(c => c.id === id);
    if (!target) return;
    if (tempMode && !target.temp) discardTempChats();
    stopDictation(true);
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
        editingMsgId: editingMsgId, draft: readDraft(), tempMode: tempMode,
      }),
      apiEffort: apiEffort,
      priceFor: priceFor,
      isApiMasterBase: isApiMasterBase,
      isUnoRouterBase: isUnoRouterBase,
      calcEval: calcEval,
      calcTool: CALC_TOOL,
      processPhoto: processPhoto,
      normalizeBase: normalizeBase,
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

/* CPA 풀이 PWA 서비스 워커 v1.3.2 — 앱 껍데기·CDN 라이브러리만 캐시하고 AI API는 절대 캐시하지 않는다 */
const VERSION = 'v1.3.2'; // 캐시 이름은 'cpa-study-v1.3.2'
const CACHE = 'cpa-study-' + VERSION;
const SHELL = [
  './',
  './index.html',
  './styles.css?v=1.3.2',
  './app.js?v=1.3.2',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-180.png'
];
const CDN_HOSTS = ['cdn.jsdelivr.net'];
const CDN_PRECACHE = [
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.js',
  'https://cdn.jsdelivr.net/npm/marked@18.4.4/lib/marked.umd.js',
  // 오프라인에서도 수식이 제대로 보이도록 핵심 KaTeX 글꼴을 미리 받아 둔다
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Main-Regular.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Main-Bold.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Main-Italic.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Main-BoldItalic.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Math-Italic.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_AMS-Regular.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Size1-Regular.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Size2-Regular.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Size3-Regular.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Size4-Regular.woff2',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/KaTeX_Typewriter-Regular.woff2'
];

function cachePut(req, res) {
  if (!res || !(res.ok || res.type === 'opaque')) return;
  caches.open(CACHE).then(cache => cache.put(req, res)).catch(() => {});
}

// CDN이 느리거나 막혀도 설치·활성화가 오래 걸리지 않게 상한 시간을 둔다 (나중에 온라인에서 받으면 fetch 핸들러가 캐시)
function addWithTimeout(cache, url, ms) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(finish, ms);
    try {
      cache.add(new Request(url, { mode: 'cors' })).then(finish, finish);
    } catch (e) { finish(); }
  });
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    await Promise.all(CDN_PRECACHE.map(u => addWithTimeout(cache, u, 4000)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k.indexOf('cpa-study-') === 0).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 같은 출처: 페이지는 항상 네트워크(캐시 금지) → 실패 시에만 캐시 폴백, 자산은 캐시 우선 + 백그라운드 갱신
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      event.respondWith(
        fetch(req, { cache: 'no-store' })
          .then(res => { cachePut('./index.html', res.clone()); return res; })
          .catch(() => caches.match('./index.html').then(hit => hit || caches.match('./')))
      );
      return;
    }
    event.respondWith(
      caches.match(req).then(hit => {
        const net = fetch(req).then(res => {
          if (res && res.ok) cachePut(req, res.clone());
          return res;
        }).catch(() => hit);
        return hit || net;
      })
    );
    return;
  }

  // CDN 라이브러리: 캐시 우선
  if (CDN_HOSTS.indexOf(url.hostname) !== -1) {
    event.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res && (res.ok || res.type === 'opaque')) cachePut(req, res.clone());
        return res;
      }))
    );
  }
  // API 등 외부 요청은 건드리지 않는다
});

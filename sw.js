/* CPA 풀이 PWA 서비스 워커 v1.2.2 — 앱 껍데기·CDN 라이브러리만 캐시하고 AI API는 절대 캐시하지 않는다 */
const VERSION = 'v1.2.2'; // 캐시 이름은 'cpa-study-v1.2.2'
const CACHE = 'cpa-study-' + VERSION;
const SHELL = [
  './',
  './index.html',
  './styles.css?v=1.2.2',
  './app.js?v=1.2.2',
  './data.js?v=1.2.2',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-180.png'
];
const CDN_HOSTS = ['cdn.jsdelivr.net'];
const CDN_PRECACHE = [
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css',
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.js',
  'https://cdn.jsdelivr.net/npm/marked@18.4.4/lib/marked.umd.js'
];

function cachePut(req, res) {
  if (!res || !(res.ok || res.type === 'opaque')) return;
  caches.open(CACHE).then(cache => cache.put(req, res)).catch(() => {});
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(async cache => {
      await cache.addAll(SHELL);
      // CDN 라이브러리는 실패해도 설치는 계속 (다음 요청 때 채워짐)
      await Promise.allSettled(CDN_PRECACHE.map(u => cache.add(new Request(u, { mode: 'cors' }))));
      await self.skipWaiting();
    })
  );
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

  // 같은 출처: 페이지는 네트워크 우선(업데이트 반영), 자산은 캐시 우선 + 백그라운드 갱신
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      event.respondWith(
        fetch(req)
          .then(res => { cachePut(req, res.clone()); return res; })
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

  // CDN 라이브러리·폰트: 캐시 우선
  if (CDN_HOSTS.indexOf(url.hostname) !== -1) {
    event.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res && (res.ok || res.type === 'opaque')) cachePut(req, res.clone());
        return res;
      }))
    );
  }
  // AI API(OpenLux 등)와 그 밖의 외부 요청은 건드리지 않는다
});

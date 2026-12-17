/* Focus Card Service Worker（T4 / T6，v1.2）
 * 策略：预缓存全部静态资源 + network-first；缓存名带版本号，新版本激活时清掉旧缓存。
 * 本文件不写任何 AI 逻辑，也不缓存任何跨域请求或 /api/* 请求。 */

const CACHE_PREFIX = "focus-card-";
const CACHE_VERSION = "v1.9.2";
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;

// 预缓存清单必须覆盖首屏与离线全流程所需的全部静态资源（相对 sw.js 所在目录 app/）。
const PRECACHE_URLS = [
  "./index.html",
  "./manifest.webmanifest",
  "./styles/base.css",
  "./styles/themes.css",
  "./src/lib/themes.js",
  "./src/ui/themePicker.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./src/main.js",
  "./src/app.js",
  "./src/pwa/register.js",
  "./src/state/store.js",
  "./src/lib/tasks.js",
  "./src/lib/timeline.js",
  "./src/ai/client.js",
  "./src/ai/cards.js",
  "./src/ai/keyStore.js",
  "./src/ui/dom.js",
  "./src/ui/icons.js",
  "./styles/studio.css",
  "./src/ui/motion.js",
  "./src/ui/aiPanel.js",
  "./src/ui/inputPage.js",
  "./src/ui/timelinePage.js",
  "./src/ui/taskAxis.js",
  "./src/ui/focusPage.js",
  "./src/ui/summaryPage.js",
  "./src/ui/settingsPage.js",
  "./src/ui/keyboard.js",
  "./src/storage/db.js",
  "./src/storage/settings.js"
];

const INDEX_URL = "./index.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (!request || request.method !== "GET") {
    return;
  }
  const requestUrl = new URL(request.url, self.location.href);
  if (requestUrl.pathname.startsWith("/api/") || requestUrl.origin !== self.location.origin) {
    return;
  }

  // 在线始终优先使用最新版本，仅在网络不可达时回读本版本。
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const key = request.mode === "navigate" ? INDEX_URL : request;
    try {
      const response = await fetch(request, {cache:"no-store"});
      if (response.ok) await cache.put(key,response.clone()).catch(()=>{});
      return response;
    } catch {
      return await cache.match(key,{ignoreSearch:true}) || Response.error();
    }
  })());
});

// 供测试读取常量（不影响 Service Worker 运行）。
self.__FOCUS_CARD_SW__ = Object.freeze({
  CACHE_PREFIX,
  CACHE_VERSION,
  CACHE_NAME,
  PRECACHE_URLS: Object.freeze([...PRECACHE_URLS])
});

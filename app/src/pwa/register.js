// Service Worker 注册（T4）：浏览器不支持或不安全上下文时静默跳过，不影响应用本身。

export const SW_URL = "./sw.js";

export function registerServiceWorker({ nav = null, win = null, url = SW_URL } = {}) {
  if (
    !nav
    || typeof nav !== "object"
    || !("serviceWorker" in nav)
    || !nav.serviceWorker
    || typeof nav.serviceWorker.register !== "function"
  ) {
    return Promise.resolve({ registered: false, reason: "unsupported" });
  }

  const register = () => {
    try {
      const result = nav.serviceWorker.register(url);
      return Promise.resolve(result)
        .then((registration) => ({ registered: true, registration }))
        .catch((error) => ({ registered: false, reason: "error", error }));
    } catch (error) {
      return Promise.resolve({ registered: false, reason: "error", error });
    }
  };

  const doc = win && win.document ? win.document : null;
  if (!doc || doc.readyState === "complete" || typeof win.addEventListener !== "function") {
    return register();
  }
  return new Promise((resolve) => {
    win.addEventListener("load", () => {
      register().then(resolve);
    }, { once: true });
  });
}

export default registerServiceWorker;

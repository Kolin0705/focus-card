import { createApp } from "./app.js";
import { registerServiceWorker } from "./pwa/register.js";

const root = document.querySelector("#app");
const main = document.querySelector("#main");

createApp({
  doc: document,
  root,
  main,
  restoreSession: true
});

// T4：注册 Service Worker（PWA 离线）。浏览器不支持或注册失败时静默跳过，不影响应用使用。
registerServiceWorker({ nav: navigator, win: window });

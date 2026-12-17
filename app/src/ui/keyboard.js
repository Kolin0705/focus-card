// 可访问性键盘助手（T4）：对话框焦点陷阱与可聚焦元素收集。
// 不依赖任何框架，手机与桌面浏览器通用。

const FOCUSABLE_SELECTOR = "button, textarea, input, select, a[href], [tabindex]";

export function isFocusable(node) {
  if (!node || node.nodeType !== 1) {
    return false;
  }
  if (node.disabled) {
    return false;
  }
  if (node.getAttribute("tabindex") === "-1") {
    return false;
  }
  if (node.hasAttribute("hidden")) {
    return false;
  }
  if (node.getAttribute("aria-hidden") === "true") {
    return false;
  }
  return true;
}

export function getFocusable(root) {
  if (!root || typeof root.querySelectorAll !== "function") {
    return [];
  }
  // 浏览器里 querySelectorAll 返回 NodeList，需要先转成数组才能 filter
  return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isFocusable);
}

// Tab / Shift+Tab 在对话框内循环；焦点在对话框外时拉回第一个（Shift 时最后一个）。
// 返回 true 表示已拦截本次 Tab。
export function trapTabKey(event, container, doc) {
  if (!event || event.key !== "Tab" || !container) {
    return false;
  }
  const focusables = getFocusable(container);
  if (focusables.length === 0) {
    if (typeof event.preventDefault === "function") {
      event.preventDefault();
    }
    return true;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = doc ? doc.activeElement : null;
  const index = focusables.indexOf(active);
  const back = Boolean(event.shiftKey);
  let next = null;
  if (index === -1) {
    next = back ? last : first;
  } else if (back && index === 0) {
    next = last;
  } else if (!back && index === focusables.length - 1) {
    next = first;
  }
  if (!next) {
    return false;
  }
  if (typeof event.preventDefault === "function") {
    event.preventDefault();
  }
  if (typeof next.focus === "function") {
    next.focus();
  }
  return true;
}

export default { getFocusable, isFocusable, trapTabKey };

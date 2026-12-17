import {controlIcon} from "./icons.js";
// 极简 DOM 构建助手：只用标准 DOM API，不依赖任何框架。

function appendChild(node, child) {
  if (child === null || child === undefined || child === false || child === true) {
    return;
  }
  if (Array.isArray(child)) {
    for (const item of child) {
      appendChild(node, item);
    }
    return;
  }
  if (typeof child === "string" || typeof child === "number") {
    const doc = node.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    if (doc) {
      node.appendChild(doc.createTextNode(String(child)));
    }
    return;
  }
  node.appendChild(child);
}

export function el(doc, tag, props = {}, ...children) {
  const node = doc.createElement(tag);
  const icon = controlIcon(doc,tag,props);
  if (icon) node.appendChild(icon);

  for (const [key, value] of Object.entries(props ?? {})) {
    if (key === "icon" || value === null || value === undefined || value === false) {
      continue;
    }
    if (key === "class") {
      node.setAttribute("class", Array.isArray(value) ? value.filter(Boolean).join(" ") : String(value));
    } else if (key === "text") {
      node.textContent = String(value);
    } else if (key === "dataset") {
      for (const [dataKey, dataValue] of Object.entries(value)) {
        if (dataValue === null || dataValue === undefined) continue;
        const attr = `data-${dataKey.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`;
        node.setAttribute(attr, String(dataValue));
      }
    } else if (key === "value") {
      node.value = value;
    } else if (key === "checked") {
      node.checked = Boolean(value);
    } else if (typeof value === "function" && key.startsWith("on") && key.length > 2) {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      node.setAttribute(key, "");
    } else {
      node.setAttribute(key, String(value));
    }
  }

  for (const child of children) {
    if (Array.isArray(child)) {
      for (const item of child) {
        appendChild(node, item);
      }
    } else {
      appendChild(node, child);
    }
  }

  return node;
}

export default el;

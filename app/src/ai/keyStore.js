// 本机 AI 密钥存储（需求 1：设置页重置 key）。
// 只保存在当前浏览器的 localStorage（键 focusCard.aiKey.v1），不写入服务器文件、不写进会话记录；
// 正式发送时由前端放在同源请求头 x-llm-api-key 中传给代理，覆盖服务端默认密钥。
// 不可用时降级为内存保存（刷新会丢失），不影响应用其他功能。

export const AI_KEY_STORAGE_KEY = "focusCard.aiKey.v1";
export const AI_KEY_MIN_LENGTH = 8;
export const AI_KEY_MAX_LENGTH = 256;

export function normalizeAiKey(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function validateAiKey(value) {
  const key = normalizeAiKey(value);
  if (!key) {
    return { ok: false, code: "empty", message: "请先输入要保存的 AI 密钥。" };
  }
  if (key.length < AI_KEY_MIN_LENGTH || key.length > AI_KEY_MAX_LENGTH || /\s/u.test(key)) {
    return {
      ok: false,
      code: "invalid_key",
      message: `AI 密钥需为 ${AI_KEY_MIN_LENGTH}–${AI_KEY_MAX_LENGTH} 个字符，且不能包含空白。`
    };
  }
  return { ok: true, key };
}

export function maskAiKey(value) {
  const key = normalizeAiKey(value);
  if (!key) {
    return "";
  }
  return key.length <= 4 ? "••••" : `••••${key.slice(-4)}`;
}

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) {
    return explicitStorage;
  }
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage;
    }
  } catch (error) {
    return null;
  }
  return "";
}

function parseKey(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return "";
  }
  try {
    const parsed = JSON.parse(raw);
    const key = normalizeAiKey(parsed && typeof parsed === "object" ? parsed.key : parsed);
    return key.length >= AI_KEY_MIN_LENGTH ? key : "";
  } catch (error) {
    return "";
  }
}

export function createAiKeyStore({ storage, key = AI_KEY_STORAGE_KEY } = {}) {
  let backing = null;
  let degraded = false;
  let memory = "";

  try {
    const candidate = resolveStorage(storage);
    if (
      candidate
      && typeof candidate.getItem === "function"
      && typeof candidate.setItem === "function"
      && typeof candidate.removeItem === "function"
    ) {
      backing = candidate;
    } else {
      degraded = true;
    }
  } catch (error) {
    degraded = true;
  }

  function load() {
    if (degraded || !backing) {
      return memory;
    }
    try {
      return parseKey(backing.getItem(key));
    } catch (error) {
      degraded = true;
      backing = null;
      return memory;
    }
  }

  function save(value) {
    const checked = validateAiKey(value);
    if (!checked.ok) {
      return { ok: false, code: checked.code, message: checked.message };
    }
    memory = checked.key;
    if (!degraded && backing) {
      try {
        backing.setItem(key, JSON.stringify({ schemaVersion: 1, key: checked.key, updatedAt: new Date().toISOString() }));
      } catch (error) {
        degraded = true;
        backing = null;
      }
    }
    return { ok: true, degraded, masked: maskAiKey(checked.key) };
  }

  function clear() {
    memory = "";
    if (!degraded && backing) {
      try {
        backing.removeItem(key);
      } catch (error) {
        degraded = true;
        backing = null;
      }
    }
    return { ok: true, degraded };
  }

  return {
    key,
    load,
    save,
    clear,
    hasKey: () => Boolean(load()),
    maskedKey: () => maskAiKey(load()),
    isDegraded: () => degraded
  };
}

export default createAiKeyStore;

// 前端 AI 客户端（T6，D-048；真实模型联调后超时放宽见 D-049）：只调用同源 /api/* 代理，不包含任何密钥。
// - preview(capability, payload)：previewOnly 预演，不调模型、不耗配额，返回脱敏后的 previewText。
// - send(capability, payload)：带 consent:true 正式发送。
export const AI_CAPABILITIES = Object.freeze(["breakdown", "hint", "review"]);
export const AI_CLIENT_TIMEOUT_MS = 100000;
export const AI_SESSION_STORAGE_KEY = "focusCard.aiSessionId";
export const AI_KEY_HEADER = "x-llm-api-key";

const ERROR_MESSAGES = Object.freeze({
  consent_required: "尚未确认发送前预览，本次没有发送",
  invalid_json: "请求格式有误",
  invalid_input: "发送内容不符合接口要求",
  too_many_tasks: "任务超过 20 条，只保留前 20 条后再试",
  too_many_items: "卡片数量超过上限",
  input_too_long: "内容过长，请精简后再试",
  payload_too_large: "请求内容过大",
  method_not_allowed: "接口方法不被支持",
  rate_limited: "请求过于频繁，请稍后再试",
  daily_quota_exceeded: "今日 AI 使用次数已达上限，请明天再试",
  provider_not_configured: "服务端尚未配置 AI 密钥，请在设置页填写或重置 AI 密钥",
  upstream_auth_error: "AI 密钥无效或已失效，请在设置页重置 AI 密钥",
  model_limit: "模型服务限流或额度不足，请核对账户余额与调用限制",
  model_config: "模型服务拒绝请求，请检查模型名称、接口地址与模型权限",
  model_length: "模型输出被截断，请减少本轮任务数量",
  upstream_timeout: "AI 响应超时",
  upstream_error: "AI 服务暂时不可用",
  invalid_model_json: "AI 返回的内容不是合法 JSON",
  invalid_model_output: "AI 返回的内容未通过格式校验",
  internal_error: "AI 代理发生内部错误",
  not_found: "AI 代理接口不存在",
  network_error: "网络连接失败或 AI 代理未启动",
  invalid_response: "AI 代理返回了无法识别的内容",
  client_timeout: "请求等待超时",
  preview_failed: "发送前预览准备失败",
  invalid_capability: "未知的 AI 能力"
});

export function aiMessageFor(code, { retryAfterSec = null, fallbackMessage = "" } = {}) {
  const seconds = Number(retryAfterSec);
  if (code === "rate_limited" && Number.isFinite(seconds) && seconds > 0) {
    return `请求过于频繁，请约 ${Math.ceil(seconds)} 秒后再试`;
  }
  if (typeof fallbackMessage === "string" && fallbackMessage.trim()) {
    return fallbackMessage;
  }
  return ERROR_MESSAGES[code] ?? "AI 暂不可用";
}

// 生成当前标签页的匿名限流标识（不放个人身份；sessionStorage 不可用时退回内存值）。
export function resolveSessionId({ storage, cryptoImpl } = {}) {
  let store = storage;
  if (store === undefined) {
    try {
      store = typeof globalThis !== "undefined" && globalThis.sessionStorage
        ? globalThis.sessionStorage
        : null;
    } catch (error) {
      store = null;
    }
  }
  try {
    const existing = store && typeof store.getItem === "function"
      ? store.getItem(AI_SESSION_STORAGE_KEY)
      : null;
    if (typeof existing === "string" && existing.length >= 8 && existing.length <= 128) {
      return existing;
    }
  } catch (error) {
    // 忽略存储读取失败，继续生成内存标识
  }
  let id = "";
  const cryptoApi = cryptoImpl ?? (typeof globalThis !== "undefined" ? globalThis.crypto : null);
  try {
    if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
      id = `s-${cryptoApi.randomUUID()}`;
    }
  } catch (error) {
    id = "";
  }
  if (!id) {
    const random = Math.random().toString(36).slice(2, 10);
    id = `s-${Date.now().toString(36)}-${random}`;
  }
  try {
    if (store && typeof store.setItem === "function") {
      store.setItem(AI_SESSION_STORAGE_KEY, id);
    }
  } catch (error) {
    // 存不进去也无妨，本次页面内仍可限流
  }
  return id;
}

export function createAiClient({
  fetchImpl = null,
  baseUrl = "",
  timeoutMs = AI_CLIENT_TIMEOUT_MS,
  sessionId = "",
  getApiKey = null
} = {}) {
  const base = String(baseUrl || "").replace(/\/+$/u, "");
  const sid = typeof sessionId === "string" && sessionId.trim() ? sessionId.trim().slice(0, 128) : resolveSessionId();
  const limit = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : AI_CLIENT_TIMEOUT_MS;

  function readApiKey() {
    if (typeof getApiKey !== "function") {
      return "";
    }
    try {
      const value = getApiKey();
      return typeof value === "string" ? value.trim().slice(0, 256) : "";
    } catch (error) {
      return "";
    }
  }

  function getFetch() {
    if (typeof fetchImpl === "function") {
      return fetchImpl;
    }
    return typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null;
  }

  async function post(capability, body) {
    if (!AI_CAPABILITIES.includes(capability)) {
      return {
        ok: false,
        fallback: true,
        code: "invalid_capability",
        message: aiMessageFor("invalid_capability")
      };
    }
    const doFetch = getFetch();
    if (!doFetch) {
      return {
        ok: false,
        fallback: true,
        code: "network_error",
        message: aiMessageFor("network_error")
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limit);
    try {
      const payload = { ...body, sessionId: sid };
      const headers = {
        "content-type": "application/json",
        "x-session-id": sid
      };
      // 自定义密钥只随正式发送请求走请求头，不进入请求体/预览文本
      const apiKey = body.previewOnly === true ? "" : readApiKey();
      if (apiKey) {
        headers[AI_KEY_HEADER] = apiKey;
      }
      const response = await doFetch(`${base}/api/${capability}`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      let parsed = null;
      try {
        parsed = response && typeof response.json === "function" ? await response.json() : null;
      } catch (error) {
        parsed = null;
      }
      const status = Number(response?.status) || 0;
      if (!parsed || typeof parsed !== "object") {
        return {
          ok: false,
          fallback: true,
          code: "invalid_response",
          status,
          message: aiMessageFor("invalid_response")
        };
      }
      const retryHeader = typeof response?.headers?.get === "function" ? response.headers.get("retry-after") : null;
      const retryAfterSec = Number.isFinite(Number(parsed.retryAfterSec))
        ? Number(parsed.retryAfterSec)
        : Number.isFinite(Number(retryHeader)) && Number(retryHeader) > 0
          ? Number(retryHeader)
          : null;
      if (!response.ok || parsed.ok !== true) {
        const code = typeof parsed.code === "string" && parsed.code ? parsed.code : `http_${status || "error"}`;
        return {
          ok: false,
          fallback: true,
          code,
          status,
          retryAfterSec,
          errors: Array.isArray(parsed.errors) ? parsed.errors.slice(0, 5) : undefined,
          message: aiMessageFor(code, {
            retryAfterSec,
            fallbackMessage: typeof parsed.message === "string" ? parsed.message : ""
          })
        };
      }
      return parsed;
    } catch (error) {
      if (error?.name === "AbortError" || controller.signal.aborted) {
        return {
          ok: false,
          fallback: true,
          code: "client_timeout",
          message: aiMessageFor("client_timeout")
        };
      }
      return {
        ok: false,
        fallback: true,
        code: "network_error",
        message: aiMessageFor("network_error")
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    sessionId: sid,
    baseUrl: base,
    timeoutMs: limit,
    async preview(capability, payload = {}) {
      const result = await post(capability, { ...payload, previewOnly: true });
      if (result.ok && result.data && typeof result.data.previewText === "string") {
        return {
          ok: true,
          preview: {
            summary: result.data.summary, model:result.data.model,
            previewText: result.data.previewText,
            redactions: Array.isArray(result.data.redactions) ? result.data.redactions : []
          }
        };
      }
      return {
        ok: false,
        code: result.code || "preview_failed",
        message: result.message || aiMessageFor(result.code || "preview_failed")
      };
    },
    async send(capability, payload = {}) {
      const result = await post(capability, { ...payload, consent: true });
      if (result.ok && result.data) {
        return { ok: true, data: result.data };
      }
      return {
        ok: false,
        fallback: true,
        code: result.code || "unknown_error",
        message: result.message || aiMessageFor(result.code || "unknown_error"),
        retryAfterSec: result.retryAfterSec ?? null,
        errors: result.errors,
        status: result.status
      };
    }
  };
}

export default createAiClient;

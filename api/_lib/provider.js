export const DEFAULT_BASE_URL = "https://open.bigmodel.cn/api/paas/v4";
export const DEFAULT_MODEL = "glm-4.7";
export const DEFAULT_TIMEOUT_MS = 90000;
// Optional provider-specific `thinking: { type }` body field (e.g. Zhipu GLM-4.5+ / GLM-5).
// Empty = do not send the field at all, so generic OpenAI-compatible endpoints are untouched.
export const THINKING_TYPES = ["enabled", "disabled", "low", "medium", "high", "max"];
export const DEFAULT_THINKING = "";

export class ProviderError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "ProviderError";
    this.code = code;
  }
}

export function getProviderConfig(env = process.env) {
  const timeout = Number(env.LLM_TIMEOUT_MS);
  const thinkingRaw = String(env.LLM_THINKING ?? (env.LLM_BASE_URL ? "" : "disabled")).trim().toLowerCase();
  return {
    apiKey: typeof env.LLM_API_KEY === "string" ? env.LLM_API_KEY.trim() : "",
    baseUrl: String(env.LLM_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, ""),
    model: String(env.LLM_MODEL || DEFAULT_MODEL).trim() || DEFAULT_MODEL,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
    thinking: THINKING_TYPES.includes(thinkingRaw) ? thinkingRaw : DEFAULT_THINKING,

  };
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {typeof fetch} [fetchImpl] injectable for tests (must never hit the real network in tests)
 */
export function createOpenAICompatibleProvider(env = process.env, fetchImpl = globalThis.fetch) {
  return {
    timeoutMs: getProviderConfig(env).timeoutMs,
    async complete({ messages, timeoutMs, apiKey, receipt }) {
      const config = getProviderConfig(env);
      const override = typeof apiKey === "string" ? apiKey.trim() : "";
      const effectiveKey = override || config.apiKey;
      if (!effectiveKey) {
        throw new ProviderError("provider_not_configured", "未配置 LLM_API_KEY");
      }
      if (typeof fetchImpl !== "function") {
        throw new ProviderError("upstream_error", "当前运行环境没有 fetch");
      }
      const controller = new AbortController();
      const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : config.timeoutMs;
      const timer = setTimeout(() => controller.abort(), limit);
      const requestBody = {
        model: config.model,
        messages,
        temperature: 0.2,
        response_format: { type: "json_object" },
      };
      if (config.thinking) requestBody.thinking = { type: config.thinking };
      try {
        const url = new URL(config.baseUrl.endsWith("/chat/completions") ? config.baseUrl : config.baseUrl + "/chat/completions");
        if (url.protocol !== "https:" && !["localhost","127.0.0.1","[::1]"].includes(url.hostname))
          throw new ProviderError("upstream_error","远程模型地址必须使用 HTTPS");
        const response = await fetchImpl(url.href, {
          redirect: "error",
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${effectiveKey}`,
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
        if (!response || !response.ok) {
          const status = response?.status ?? 0;
          // 401/403：密钥无效、过期或无权限 → 前端提示去设置页重置 AI 密钥
          if (status === 401 || status === 403) {
            throw new ProviderError("upstream_auth_error", `模型服务鉴权失败 HTTP ${status}`);
          }
          if (status === 429) throw new ProviderError("model_limit");
          if (status === 400 || status === 404) throw new ProviderError("model_config");
          throw new ProviderError("upstream_error", `模型服务返回 HTTP ${response?.status ?? "unknown"}`);
        }
        let payload;
        try {
          payload = await response.json();
        } catch {
          throw new ProviderError("upstream_error", "模型服务响应不是合法 JSON");
        }
        if (payload?.choices?.[0]?.finish_reason === "length") throw new ProviderError("model_length");
        const content = payload?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || content.trim().length === 0) {
          throw new ProviderError("upstream_error", "模型响应缺少 choices[0].message.content");
        }
        if (receipt) {
          const id = payload.id || response.headers?.get?.("x-request-id");
          receipt.id = typeof id === "string" ? id.slice(0,160) : "";
          receipt.model = typeof payload.model === "string" ? payload.model.slice(0,120) : "";
          receipt.tokens = Number.isSafeInteger(payload.usage?.total_tokens) ? payload.usage.total_tokens : null;
        }
        return content;
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        if (controller.signal.aborted || err?.name === "AbortError") {
          throw new ProviderError("upstream_timeout", `模型调用超过 ${limit} ms 超时`);
        }
        throw new ProviderError("upstream_error", "模型服务请求失败");
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Parse model text as a JSON object; tolerates a surrounding ```json fence. */
export function parseModelJson(text) {
  if (typeof text !== "string") return { ok: false, code: "invalid_model_json" };
  let raw = text.trim();
  if (raw.startsWith("```")) {
    raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  try {
    const value = JSON.parse(raw);
    if (value === null || typeof value !== "object") return { ok: false, code: "invalid_model_json" };
    return { ok: true, value };
  } catch {
    return { ok: false, code: "invalid_model_json" };
  }
}


export const resolveProvider = createOpenAICompatibleProvider;

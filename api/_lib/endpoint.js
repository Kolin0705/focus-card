// Shared request pipeline for the four AI endpoints.
// Order: method → JSON body → input validation → size limit → previewOnly? → consent →
//        sanitize + compose prompt → rate limit / daily quota → provider → JSON parse → schema validate.

import { sendJson, sendError, readJsonBody, getClientMeta } from "./http.js";
import { sanitizeText } from "./sanitize.js";
import { getSharedRateLimiter } from "./ratelimit.js";
import { getProviderConfig, resolveProvider, ProviderError, parseModelJson } from "./provider.js";

export const MAX_INPUT_CHARS = 4000;
export const MAX_TASKS = 20;

const FALLBACK_CODES = new Set(["model_limit","model_config","model_length","provider_not_configured", "upstream_auth_error", "upstream_timeout", "upstream_error"]);

// 用户在设置页保存的自定义密钥通过同源请求头 x-llm-api-key 传入（只用于正式发送，不进入预览文本与日志）。
function readCustomApiKey(req) {
  const headers = req && req.headers && typeof req.headers === "object" ? req.headers : {};
  let raw = "";
  for (const [name, value] of Object.entries(headers)) {
    if (String(name).toLowerCase() === "x-llm-api-key") {
      raw = Array.isArray(value) ? value[0] : value;
      break;
    }
  }
  if (raw === undefined || raw === null) return { ok: true, key: "" };
  const key = String(raw).trim();
  if (!key) return { ok: true, key: "" };
  if (key.length < 8 || key.length > 256 || /\s/u.test(key)) {
    return { ok: false };
  }
  return { ok: true, key };
}

/**
 * @param {object} definition
 * @param {string} definition.capability "breakdown" | "hint" | "review" | "plan"
 * @param {(body: object) => ({ok:true, values:object, charCount:number} | {ok:false, code?:string, message?:string, status?:number})} definition.prepare
 * @param {(values: object, san: (text:string)=>string) => {previewText:string, messages:Array<{role:string,content:string}>}} definition.compose
 * @param {(value: any, values: object) => {ok:true, value:any} | {ok:false, errors:string[]}} definition.validateOutput
 */
export function createEndpoint(definition) {
  const { capability, prepare, compose, validateOutput, provider = null, limiter = null } = definition;

  return async function handler(req, res) {
    try {
      const method = String(req.method || "GET").toUpperCase();
      if (method !== "POST") {
        sendError(res, 405, "method_not_allowed", "仅支持 POST 请求", { Allow: "POST" });
        return;
      }

      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        if (parsed.code === "payload_too_large") {
          sendError(res, 413, "payload_too_large", "请求体过大");
        } else {
          sendError(res, 400, "invalid_json", "请求体必须是合法 JSON");
        }
        return;
      }
      const body = parsed.value;
      if (body === null || typeof body !== "object" || Array.isArray(body)) {
        sendError(res, 400, "invalid_input", "请求体必须是 JSON 对象");
        return;
      }

      const prepared = prepare(body);
      if (!prepared || prepared.ok !== true) {
        const failure = prepared || {};
        sendError(res, failure.status || 400, failure.code || "invalid_input", failure.message || "请求参数无效");
        return;
      }
      if (typeof prepared.charCount === "number" && prepared.charCount > MAX_INPUT_CHARS) {
        sendError(res, 400, "input_too_long", `输入总长度不能超过 ${MAX_INPUT_CHARS} 字符`);
        return;
      }

      const previewOnly = body.previewOnly === true;
      if (!previewOnly && body.consent !== true) {
        sendError(res, 400, "consent_required", "请先展示发送前预览并取得用户确认（consent: true）");
        return;
      }

      const sanitizeEnabled = body.sanitize !== false;
      const redactions = [];
      const san = typeof compose === "function" && sanitizeEnabled
        ? (text) => {
            const result = sanitizeText(text);
            redactions.push(...result.redactions);
            return result.sanitizedText;
          }
        : (text) => (typeof text === "string" ? text : "");

      const composed = compose(prepared.values, san);

      // Preview mode: input validation + server-side sanitization only. Never calls the model,
      // never needs consent, never consumes quota — lets the client show the masked text first.
      const config = getProviderConfig();
      const model = config.model;
      const host = new URL(config.baseUrl).host;
      if (previewOnly) {
        sendJson(res, 200, { ok: true, data: { summary:composed.summary, model, previewText: `模型：${model}（${host}）\n${composed.previewText}`, redactions } });
        return;
      }

      const { ip, sessionId } = getClientMeta(req, body);
      const keys = [`ip:${ip}`];
      if (sessionId) keys.push(`session:${sessionId}`);
      const activeLimiter = limiter || getSharedRateLimiter();
      const rate = activeLimiter.check(keys);
      if (rate && rate.allowed === false) {
        const retryAfterSec = Number.isInteger(rate.retryAfterSec) && rate.retryAfterSec > 0 ? rate.retryAfterSec : 1;
        sendJson(
          res,
          429,
          {
            ok: false,
            fallback: true,
            code: rate.code === "daily_quota_exceeded" ? "daily_quota_exceeded" : "rate_limited",
            retryAfterSec,
            message: rate.code === "daily_quota_exceeded" ? "今日 AI 使用次数已达上限，请明天再试" : "请求过于频繁，请稍后再试",
          },
          { "Retry-After": String(retryAfterSec) },
        );
        return;
      }

      const activeProvider = provider || resolveProvider();
      const customKey = readCustomApiKey(req);
      if (!customKey.ok) {
        sendError(res, 400, "invalid_input", "AI 密钥格式无效：需为 8–256 个字符且不含空白");
        return;
      }
      const receipt = {host, requestedModel:model, at:new Date().toISOString()};
      let content;
      try {
        content = await activeProvider.complete({
          capability, receipt,
          messages: composed.messages,
          timeoutMs: activeProvider.timeoutMs,
          apiKey: customKey.key,
        });
      } catch (err) {
        const code = err instanceof ProviderError ? err.code : "upstream_error";
        if (FALLBACK_CODES.has(code)) {
          sendJson(res, 200, { ok: false, fallback: true, code });
          return;
        }
        sendJson(res, 200, { ok: false, fallback: true, code: "upstream_error" });
        return;
      }

      const parsedModel = parseModelJson(content);
      if (!parsedModel.ok) {
        sendJson(res, 200, { ok: false, fallback: true, code: "invalid_model_json" });
        return;
      }

      let validated;
      try {
        validated = validateOutput(parsedModel.value, prepared.values);
      } catch {
        validated = { ok: false, errors: ["输出校验异常"] };
      }
      if (!validated || validated.ok !== true) {
        const payload = { ok: false, fallback: true, code: "invalid_model_output" };
        if (Array.isArray(validated?.errors) && validated.errors.length > 0) {
          payload.errors = validated.errors.slice(0, 5);
        }
        sendJson(res, 200, payload);
        return;
      }

      validated.value.model = receipt.model || model;
      if (capability === "breakdown") {
        validated.value.receipt = {...receipt, raw:content};
      }
      sendJson(res, 200, { ok: true, data: validated.value });
    } catch {
      sendJson(res, 200, { ok: false, fallback: true, code: "internal_error" });
    }
  };
}

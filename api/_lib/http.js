// HTTP helpers shared by Vercel Node Functions and api/dev-server.js.
// Vercel style: req.body is already parsed; raw Node http: body arrives as a stream.

const MAX_BODY_BYTES = 100 * 1024;

export function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  for (const [key, value] of Object.entries(extraHeaders)) {
    res.setHeader(key, value);
  }
  res.end(body);
}

export function sendError(res, status, code, message, extraHeaders = {}) {
  const payload = { ok: false, fallback: true, code };
  if (message) payload.message = message;
  sendJson(res, status, payload, extraHeaders);
}

/** Returns { ok: true, value } or { ok: false, code: "invalid_json" | "payload_too_large" }. */
export async function readJsonBody(req) {
  let raw = req.body;
  if (raw === undefined) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) return { ok: false, code: "payload_too_large" };
      chunks.push(buf);
    }
    raw = Buffer.concat(chunks).toString("utf8");
  }
  if (Buffer.isBuffer(raw)) raw = raw.toString("utf8");
  if (typeof raw === "string") {
    if (raw.trim().length === 0) return { ok: false, code: "invalid_json" };
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return { ok: false, code: "payload_too_large" };
    try {
      return { ok: true, value: JSON.parse(raw) };
    } catch {
      return { ok: false, code: "invalid_json" };
    }
  }
  if (raw !== null && typeof raw === "object") return { ok: true, value: raw };
  return { ok: false, code: "invalid_json" };
}

/** Best-effort client identity for rate limiting (proxy header first, socket fallback). */
export function getClientMeta(req, body) {
  const headers = req.headers || {};
  const forwarded = typeof headers["x-forwarded-for"] === "string"
    ? headers["x-forwarded-for"].split(",")[0].trim()
    : "";
  const realIp = typeof headers["x-real-ip"] === "string" ? headers["x-real-ip"].trim() : "";
  const socketIp = req.socket?.remoteAddress || req.connection?.remoteAddress || "";
  const ip = (forwarded || realIp || socketIp || "unknown").slice(0, 128);
  const headerSession = typeof headers["x-session-id"] === "string" ? headers["x-session-id"].trim() : "";
  const bodySession = body && typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  const sessionId = (headerSession || bodySession).slice(0, 128);
  return { ip, sessionId };
}

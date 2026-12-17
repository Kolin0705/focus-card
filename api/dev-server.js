// Local same-origin dev server (zero dependency, Node built-in http).
// Usage: node api/dev-server.js [--port 8795] [--host 127.0.0.1]
// Serves app/ as static files and mounts /api/breakdown|hint|review using the same
// Vercel-style handlers as production.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sendJson } from "./_lib/http.js";
import { getProviderConfig } from "./_lib/provider.js";
import breakdownHandler from "./breakdown.js";
import hintHandler from "./hint.js";
import reviewHandler from "./review.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_APP_ROOT = path.resolve(__dirname, "..", "app");
const DEFAULT_PORT = 8795;
const DEFAULT_HOST = "127.0.0.1";
const MAX_API_BODY_BYTES = 2 * 1024 * 1024;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const DEFAULT_HANDLERS = {
  breakdown: breakdownHandler,
  hint: hintHandler,
  review: reviewHandler,
};

function contentTypeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

function sendText(res, status, text, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  res.end(text);
}

function serveStatic(req, res, pathname, appRoot) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
    return;
  }
  const relative = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(appRoot, `.${path.posix.normalize(relative)}`);
  const rootWithSep = appRoot.endsWith(path.sep) ? appRoot : appRoot + path.sep;
  if (filePath !== appRoot && !filePath.startsWith(rootWithSep)) {
    sendText(res, 403, "Forbidden");
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      sendText(res, 404, "Not Found");
      return;
    }
    res.statusCode = 200;
    res.setHeader("content-type", contentTypeFor(filePath));
    res.setHeader("content-length", String(stat.size));
    res.setHeader("cache-control", "no-store");
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => {
      if (!res.headersSent) sendText(res, 500, "Internal Server Error");
      else res.destroy();
    });
    stream.pipe(res);
  });
}

async function invokeApiHandler(handler, req, res) {
  if (req.method === "POST") {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_API_BODY_BYTES) {
        tooLarge = true;
        break;
      }
      chunks.push(buf);
    }
    if (tooLarge) {
      sendJson(res, 413, { ok: false, fallback: true, code: "payload_too_large", message: "请求体过大" });
      return;
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    if (raw.length === 0) {
      req.body = undefined;
    } else {
      try {
        req.body = JSON.parse(raw);
      } catch {
        req.body = raw;
      }
    }
  }
  req.query = {};
  await handler(req, res);
}

/**
 * Create the dev HTTP server. Exported for tests; CLI startup happens only when run directly.
 * @param {{ appRoot?: string, handlers?: Record<string, Function> }} [options]
 */
export function createDevServer(options = {}) {
  const appRoot = path.resolve(options.appRoot || DEFAULT_APP_ROOT);
  const handlers = { ...DEFAULT_HANDLERS, ...(options.handlers || {}) };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        sendText(res, 400, "Bad Request");
        return;
      }
      if (pathname === "/api/status" && req.method === "GET") {
        const config = getProviderConfig();
        sendJson(res, 200, {version:"1.9.2", model:config.model, host:new URL(config.baseUrl).host, configured:Boolean(config.apiKey)});
        return;
      }
      if (pathname === "/api" || pathname.startsWith("/api/")) {
        const name = pathname.slice("/api/".length).split("/")[0] || "";
        const handler = Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : null;
        if (!handler) {
          sendJson(res, 404, { ok: false, fallback: true, code: "not_found", message: "未知的 API 路由" });
          return;
        }
        await invokeApiHandler(handler, req, res);
        return;
      }
      serveStatic(req, res, pathname, appRoot);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 200, { ok: false, fallback: true, code: "internal_error" });
      } else {
        res.end();
      }
    }
  });
}

export function parseCliArgs(argv, env = process.env) {
  const args = { port: Number(env.PORT) || DEFAULT_PORT, host: env.HOST || DEFAULT_HOST };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === "--port" && argv[i + 1] !== undefined) {
      args.port = Number(argv[i + 1]);
      i += 1;
    } else if (item.startsWith("--port=")) {
      args.port = Number(item.slice("--port=".length));
    } else if (item === "--host" && argv[i + 1] !== undefined) {
      args.host = String(argv[i + 1]);
      i += 1;
    } else if (item.startsWith("--host=")) {
      args.host = item.slice("--host=".length);
    }
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) args.port = DEFAULT_PORT;
  if (!args.host) args.host = DEFAULT_HOST;
  return args;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const { port, host } = parseCliArgs(process.argv.slice(2));
  const server = createDevServer();
  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    const config = getProviderConfig(process.env);
    const providerNote = config.model + (config.apiKey ? " · 服务端已配置密钥" : " · 请在设置中填写密钥");
    console.log(`[focus-card] dev server: http://${host}:${actualPort}/`);
    console.log("[focus-card] api: POST /api/breakdown | /api/hint | /api/review");
    console.log(`[focus-card] provider: ${providerNote}`);
  });
}

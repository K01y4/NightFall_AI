import { createServer } from "node:http";
import { isIP } from "node:net";
import { ApiError } from "./errors.js";

const maxBytes = 8192;
const maxTextLength = 1000;
const windowMs = 60_000;

function json(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(value));
}

async function readText(request) {
  const mediaType = (request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Передайте тело запроса в формате application/json.");
  }
  const tooLarge = () => new ApiError(413, "BODY_TOO_LARGE", "Тело запроса больше 8 КиБ.");
  if (Number(request.headers["content-length"]) > maxBytes) throw tooLarge();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Проверьте синтаксис JSON.");
  }
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (!text || [...text].length > maxTextLength) {
    throw new ApiError(400, "INVALID_TEXT", "Введите описание подписки длиной от 1 до 1000 символов.");
  }
  return text;
}

// Прокси на этой же машине должен сам выставлять X-Real-IP из адреса клиента.
function clientIp(request, trustLocalProxy) {
  const peer = request.socket.remoteAddress;
  const forwarded = request.headers["x-real-ip"];
  if (trustLocalProxy && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer) &&
      typeof forwarded === "string" && isIP(forwarded)) return forwarded;
  return peer;
}

export function createApp({ parseSubscription, trustLocalProxy = false, limitPerMinute = 10, now = Date.now }) {
  const clients = new Map();
  let nextSweep = 0;

  function checkRate(ip) {
    const time = now();
    if (time >= nextSweep) {
      for (const [key, entry] of clients) {
        if (time >= entry.until) clients.delete(key);
      }
      nextSweep = time + windowMs;
    }
    let entry = clients.get(ip);
    if (!entry || time >= entry.until) {
      entry = { count: 0, until: time + windowMs };
      clients.set(ip, entry);
    }
    if (entry.count >= limitPerMinute) {
      throw new ApiError(429, "RATE_LIMITED", "Слишком много запросов. Повторите позже.",
        Math.ceil((entry.until - time) / 1000));
    }
    entry.count += 1;
  }

  return createServer(async (request, response) => {
    try {
      const path = request.url.split("?")[0];
      if (path === "/health" && request.method === "GET") return json(response, 200, { status: "ok" });
      if (path !== "/api/subscriptions/parse") return json(response, 404, { error: { code: "NOT_FOUND", message: "Маршрут не найден." } });
      if (request.method !== "POST") {
        return json(response, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Используйте POST." } }, { Allow: "POST" });
      }
      checkRate(clientIp(request, trustLocalProxy));
      const text = await readText(request);
      json(response, 200, await parseSubscription(text));
    } catch (error) {
      request.resume();
      const failure = error instanceof ApiError ? error :
        new ApiError(500, "INTERNAL_ERROR", "При обработке запроса произошла ошибка.");
      const headers = failure.retryAfter ? { "Retry-After": String(failure.retryAfter) } : {};
      json(response, failure.status, { error: { code: failure.code, message: failure.message } }, headers);
    }
  });
}

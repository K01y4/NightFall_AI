import { createServer } from "node:http";

function json(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

export function createApp() {
  return createServer((request, response) => {
    const path = request.url.split("?")[0];
    if (path === "/health" && request.method === "GET") return json(response, 200, { status: "ok" });
    json(response, 404, { error: { code: "NOT_FOUND", message: "Маршрут не найден." } });
  });
}

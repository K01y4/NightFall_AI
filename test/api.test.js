import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../src/http.js";
import { createGigaChatParser } from "../src/gigachat.js";
import { subscriptionSchema } from "../src/subscription.js";

const draft = { service: "Иви", amountRub: 399, nextChargeDate: null, period: { count: 3, unit: "month" }, category: "Фильмы" };
const input = "За Иви плачу 399 рублей раз в три месяца.";
const token = (name = "test-token") => Response.json({ access_token: name, expires_at: Date.now() + 1_800_000 });
const answer = (content = JSON.stringify(draft), reason = "stop") =>
  Response.json({ choices: [{ finish_reason: reason, message: { content } }] });

async function serve(t, parseSubscription, options = {}) {
  const server = createApp({ parseSubscription, ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return "http://127.0.0.1:" + server.address().port;
}

function post(base, body = JSON.stringify({ text: input }), headers = {}) {
  return fetch(base + "/api/subscriptions/parse", {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body,
  });
}

test("HTTP → OAuth Freemium → структурированный ответ, токен используется повторно", async (t) => {
  const calls = [];
  const parse = createGigaChatParser({
    credentials: "test-key", model: "GigaChat-2",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return url.includes("/oauth") ? token() : answer();
    },
  });
  const base = await serve(t, parse);
  for (let i = 0; i < 2; i++) {
    const response = await post(base);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), draft);
  }
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://ngw.devices.sberbank.ru:9443/api/v2/oauth");
  assert.equal(calls[0].options.body.get("scope"), "GIGACHAT_API_PERS");
  assert.equal(calls[0].options.headers.Authorization, "Basic test-key");
  assert.match(calls[0].options.headers.RqUID, /^[\da-f-]{36}$/);
  assert.equal(calls[1].url, "https://api.giga.chat/v1/chat/completions");
  assert.equal(calls[1].options.headers.Authorization, "Bearer test-token");
  const payload = JSON.parse(calls[1].options.body);
  assert.equal(payload.model, "GigaChat-2");
  assert.deepEqual(payload.response_format, { type: "json_schema", schema: subscriptionSchema, strict: true });
  assert.deepEqual(payload.messages[1], { role: "user", content: input });
});

test("401 приводит к одному обновлению токена и повтору генерации", async () => {
  const headers = [];
  const results = [token("old"), new Response(null, { status: 401 }), token("new"), answer()];
  const parse = createGigaChatParser({ credentials: "test-key", fetchImpl: async (_, options) => {
    headers.push(options.headers.Authorization);
    return results.shift();
  } });
  assert.deepEqual(await parse(input), draft);
  assert.deepEqual(headers, ["Basic test-key", "Bearer old", "Basic test-key", "Bearer new"]);
});

test("занятый поток возвращает 429, по завершении принимает следующую карточку", async () => {
  const entered = Promise.withResolvers();
  const paused = Promise.withResolvers();
  const parse = createGigaChatParser({ credentials: "test-key", fetchImpl: async (url) => {
    if (url.includes("/oauth")) return token();
    entered.resolve();
    await paused.promise;
    return answer();
  } });
  const first = parse(input);
  await entered.promise;
  await assert.rejects(parse(input), { status: 429, code: "AI_BUSY" });
  paused.resolve();
  assert.deepEqual(await first, draft);
  assert.deepEqual(await parse(input), draft);
});

test("таймаут провайдера освобождает поток", async (t) => {
  let stall = true;
  const parse = createGigaChatParser({
    credentials: "test-key", timeoutMs: 40,
    fetchImpl: async (url, { signal }) => {
      if (url.includes("/oauth")) return token();
      if (stall) await new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      return answer();
    },
  });
  const base = await serve(t, parse);
  const failed = await post(base);
  assert.equal(failed.status, 504);
  assert.equal((await failed.json()).error.code, "AI_TIMEOUT");
  stall = false;
  assert.deepEqual(await (await post(base)).json(), draft);
});

test("ошибки провайдера и повреждённые ответы получают отдельные статусы HTTP", async (t) => {
  const results = [
    new Response(null, { status: 429, headers: { "Retry-After": "17" } }),
    new Response(null, { status: 503 }), answer("{"), answer(JSON.stringify(draft), "length"),
    answer(JSON.stringify({ ...draft, nextChargeDate: "2027-02-31" })),
  ];
  const parse = createGigaChatParser({ credentials: "test-key", fetchImpl: async (url) =>
    url.includes("/oauth") ? token() : results.shift() });
  const base = await serve(t, parse);
  for (const [status, code] of [[429, "PROVIDER_BUSY"], [503, "PROVIDER_UNAVAILABLE"],
    [502, "INVALID_MODEL_RESPONSE"], [502, "INVALID_MODEL_RESPONSE"], [502, "INVALID_MODEL_RESPONSE"]]) {
    const response = await post(base);
    assert.equal(response.status, status);
    const failure = (await response.json()).error;
    assert.equal(failure.code, code);
    assert.deepEqual(Object.keys(failure).sort(), ["code", "message"]);
    if (status === 429) assert.equal(response.headers.get("retry-after"), "17");
  }
});

test("диагностика различает недействительный OAuth-ответ и сетевую ошибку генерации", async () => {
  const credentials = "fixture-secret";
  for (const [response, diagnostic] of [
    [new Response("", { status: 401 }), /OAuth.*HTTP 401/],
    [new Response("fixture-secret#invalid"), /OAuth.*HTTP-ответа.*некорректный JSON/],
    [Response.json({ expires_at: Date.now() }), /OAuth, access_token/],
    [Response.json({ access_token: "unused" }), /OAuth, expires_at/],
  ]) {
    const parse = createGigaChatParser({ credentials, fetchImpl: async () => response });
    await assert.rejects(parse(input), (error) => {
      assert.match(error.diagnostic, diagnostic);
      assert.ok(!error.diagnostic.includes(credentials));
      return true;
    });
  }
  const parse = createGigaChatParser({ credentials, fetchImpl: async (url) => {
    if (url.includes("/oauth")) return token();
    throw Object.assign(new Error("private response"), { code: "ECONNRESET" });
  } });
  await assert.rejects(parse(input), { diagnostic: /Генерация.*ECONNRESET/ });
});

test("невалидные входные данные отсекаются до обращения к модели", async (t) => {
  let count = 0;
  const base = await serve(t, () => { count++; return draft; });
  for (const [body, headers, status] of [
    ["{", {}, 400], ["{}", {}, 400], ['{"text":"  "}', {}, 400],
    [JSON.stringify({ text: "а".repeat(1001) }), {}, 400], ["{}", { "content-type": "text/plain" }, 415],
    ["x".repeat(8193), {}, 413],
  ]) {
    assert.equal((await post(base, body, headers)).status, status);
  }
  async function* chunks() { yield "x".repeat(4096); yield "y".repeat(4097); }
  const streamed = await fetch(base + "/api/subscriptions/parse", {
    method: "POST", headers: { "content-type": "application/json" }, body: chunks(), duplex: "half",
  });
  assert.equal(streamed.status, 413);
  assert.equal(count, 0);
});

test("лимит по IP снимается через минуту, подмена X-Real-IP игнорируется", async (t) => {
  let time = 0;
  const base = await serve(t, () => draft, { limitPerMinute: 1, now: () => time });
  assert.equal((await post(base)).status, 200);
  const retry = await post(base, undefined, { "x-real-ip": "203.0.113.1" });
  assert.equal(retry.status, 429);
  assert.equal(retry.headers.get("retry-after"), "60");
  time += 60_000;
  assert.equal((await post(base)).status, 200);
});

test("сервис без ключа отвечает на health и явно сообщает об отсутствии настройки", async (t) => {
  const base = await serve(t, createGigaChatParser({ credentials: "" }));
  assert.deepEqual(await (await fetch(base + "/health")).json(), { status: "ok" });
  const response = await post(base);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "AI_NOT_CONFIGURED");
});

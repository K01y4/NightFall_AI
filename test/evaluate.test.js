import test from "node:test";
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { getCACertificates } from "node:tls";
import { format } from "node:util";

test("evaluate подключает сертификат к обоим запросам и объясняет причину каждого отказа", async (t) => {
  const { cases } = JSON.parse(await readFile(new URL("../examples/evaluation.json", import.meta.url), "utf8"));
  const pem = await readFile(new URL("../certs/russian-ca.pem", import.meta.url), "utf8");
  const cert = new X509Certificate(pem);
  assert.ok(cert.ca && cert.verify(cert.publicKey));
  assert.equal(cert.fingerprint256, "D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31");
  let sample = 0;
  const fakeApi = http.createServer((request, response) => {
    request.resume();
    if (request.url.endsWith("/oauth")) {
      return response.end(JSON.stringify({ access_token: "fixture-token", expires_at: Date.now() + 120_000 }));
    }
    const index = sample++;
    const draft = cases[index].expected;
    if (index === 0) return response.end("private-body");
    if (index === 1) return response.end('{"choices":[]}');
    let content = JSON.stringify(draft);
    if (index === 2) content = "{";
    if (index === 3) content = JSON.stringify({ ...draft, nextChargeDate: "2027-02-31" });
    const finish_reason = index === 4 ? "length" : "stop";
    response.end(JSON.stringify({ choices: [{ finish_reason, message: { content } }] }));
  });
  fakeApi.listen(0, "127.0.0.1");
  await once(fakeApi, "listening");
  t.after(() => new Promise((resolve) => fakeApi.close(resolve)));

  const destinations = new Set();
  t.mock.method(https, "request", (url, options, callback) => {
    destinations.add(new URL(url).hostname);
    assert.ok(options.agent.options.ca.includes(pem));
    for (const root of getCACertificates("default")) assert.ok(options.agent.options.ca.includes(root));
    return http.request({
      host: "127.0.0.1", port: fakeApi.address().port, path: new URL(url).pathname,
      method: options.method, signal: options.signal, headers: options.headers,
    }, callback);
  });
  const originalKey = process.env.GIGACHAT_CREDENTIALS;
  const originalExitCode = process.exitCode;
  t.after(() => {
    if (originalKey === undefined) delete process.env.GIGACHAT_CREDENTIALS;
    else process.env.GIGACHAT_CREDENTIALS = originalKey;
    process.exitCode = originalExitCode;
  });
  process.env.GIGACHAT_CREDENTIALS = "fixture-key";
  const lines = [];
  t.mock.method(console, "log", (...args) => lines.push(format(...args)));
  await import("../scripts/evaluate.js");
  const output = lines.join("\n");
  assert.equal(process.exitCode, 1);
  assert.deepEqual([...destinations].sort(), ["api.giga.chat", "ngw.devices.sberbank.ru"]);
  assert.match(output, /Модель .+\. Контрольных фраз — 12/);
  assert.match(output, /\[INVALID_MODEL_RESPONSE\] — Генерация, тело HTTP-ответа — некорректный JSON/);
  assert.match(output, /в ответе отсутствует choices\[0\]/);
  assert.match(output, /choices\[0\]\.message\.content — некорректный JSON/);
  assert.match(output, /nextChargeDate — календарной даты 2027-02-31 не существует/);
  assert.match(output, /finish_reason=length/);
  assert.match(output, /Совпало полей: 35\/60.*Карточек целиком: 7\/12\. Ошибок запроса: 5/);
  assert.doesNotMatch(output, /fixture-key|fixture-token|private-body/);
});

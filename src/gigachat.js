import { randomUUID } from "node:crypto";
import { postToGigaChat } from "./gigachat-https.js";

export const defaultModel = "GigaChat-2-Max";
const oauthUrl = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth";
const chatUrl = "https://api.giga.chat/v1/chat/completions";

async function readJson(response, stage) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(stage + " — провайдер вернул HTTP " + response.status + ".");
  }
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(stage + " — некорректный JSON.");
  }
}

export async function accessToken({
  credentials = process.env.GIGACHAT_CREDENTIALS?.trim(),
  fetchImpl = postToGigaChat,
  signal = AbortSignal.timeout(12_000),
} = {}) {
  if (!credentials) throw new Error("На сервере не настроен доступ к GigaChat.");

  const response = await fetchImpl(oauthUrl, {
    method: "POST", signal, redirect: "error",
    headers: {
      Authorization: "Basic " + credentials,
      RqUID: randomUUID(),
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ scope: "GIGACHAT_API_PERS" }),
  });
  const result = await readJson(response, "OAuth");
  if (typeof result?.access_token !== "string" || !result.access_token.trim()) {
    throw new Error("OAuth — отсутствует токен доступа.");
  }
  if (!Number.isFinite(result.expires_at) || result.expires_at <= Date.now()) {
    throw new Error("OAuth — недействительный срок действия токена.");
  }
  return result.access_token;
}

export async function generateText(text, {
  credentials,
  model = process.env.GIGACHAT_MODEL || defaultModel,
  fetchImpl = postToGigaChat,
  signal = AbortSignal.timeout(12_000),
} = {}) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Введите текст запроса.");

  const bearer = await accessToken({ credentials, fetchImpl, signal });
  const response = await fetchImpl(chatUrl, {
    method: "POST", signal, redirect: "error",
    headers: {
      Authorization: "Bearer " + bearer,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: text }],
      temperature: 0.1,
      max_tokens: 300,
    }),
  });
  const data = await readJson(response, "Генерация");
  const choice = data?.choices?.[0];
  if (!choice) throw new Error("Генерация — в ответе отсутствует choices[0].");
  if (choice.finish_reason !== "stop") throw new Error("GigaChat не завершил генерацию ответа.");
  const content = choice.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("GigaChat вернул пустой ответ.");
  return content;
}

import { randomUUID } from "node:crypto";
import { postToGigaChat } from "./gigachat-https.js";

const oauthUrl = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth";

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
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("OAuth — провайдер вернул HTTP " + response.status + ".");
  }

  const text = await response.text();
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error("OAuth — некорректный JSON.");
  }
  if (typeof result?.access_token !== "string" || !result.access_token.trim()) {
    throw new Error("OAuth — отсутствует токен доступа.");
  }
  if (!Number.isFinite(result.expires_at) || result.expires_at <= Date.now()) {
    throw new Error("OAuth — недействительный срок действия токена.");
  }
  return result.access_token;
}

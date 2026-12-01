import { randomUUID } from "node:crypto";
import { ApiError, invalidModelResponse } from "./errors.js";
import { extractionPrompt, subscriptionSchema, validateDraft } from "./subscription.js";

const oauthUrl = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth";
const chatUrl = "https://api.giga.chat/v1/chat/completions";

async function checkStatus(response) {
  if (response.ok) return;
  await response.body?.cancel();
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    throw new ApiError(429, "PROVIDER_BUSY", "Достигнут лимит GigaChat. Повторите запрос позже.",
      Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 5);
  }
  if ([400, 401, 403].includes(response.status)) {
    throw new ApiError(503, "PROVIDER_REJECTED", "GigaChat отклонил запрос. Проверьте доступ и настройки модели на сервере.");
  }
  throw new ApiError(503, "PROVIDER_UNAVAILABLE", "GigaChat временно недоступен. Можно заполнить карточку вручную.");
}

export function createGigaChatParser({
  credentials = process.env.GIGACHAT_CREDENTIALS?.trim(),
  model = process.env.GIGACHAT_MODEL || "GigaChat-2",
  fetchImpl = fetch,
  referenceTime = () => new Date(),
  timeoutMs = 12_000,
} = {}) {
  let token;
  let busy = false;

  async function accessToken(signal) {
    if (token && token.expires_at > Date.now() + 30_000) return token.access_token;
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
    await checkStatus(response);
    const result = await response.json();
    if (!result || typeof result.access_token !== "string" || !result.access_token ||
        !Number.isFinite(result.expires_at) || result.expires_at <= Date.now()) {
      throw invalidModelResponse();
    }
    token = result;
    return token.access_token;
  }

  function completion(bearer, body, signal) {
    return fetchImpl(chatUrl, {
      method: "POST", signal, redirect: "error",
      headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json", Accept: "application/json" },
      body,
    });
  }

  return async function parseSubscription(text) {
    if (!credentials) throw new ApiError(503, "AI_NOT_CONFIGURED", "На сервере не настроен доступ к GigaChat.");
    if (busy) throw new ApiError(429, "AI_BUSY", "Сервис разбирает другую подписку. Повторите запрос чуть позже.", 2);
    // Авторизация и генерация делят общий таймаут на один запрос Freemium.
    const signal = AbortSignal.timeout(timeoutMs);
    busy = true;
    try {
      const body = JSON.stringify({
        model,
        messages: [{ role: "system", content: extractionPrompt(referenceTime()) }, { role: "user", content: text }],
        response_format: { type: "json_schema", schema: subscriptionSchema, strict: true },
        temperature: 0.1,
        max_tokens: 300,
      });
      let response = await completion(await accessToken(signal), body, signal);
      if (response.status === 401) {
        await response.body?.cancel();
        token = undefined;
        response = await completion(await accessToken(signal), body, signal);
        if (response.status === 401) token = undefined;
      }
      await checkStatus(response);
      const data = await response.json();
      const choice = data?.choices?.[0];
      if (choice?.finish_reason !== "stop" || typeof choice.message?.content !== "string") {
        throw invalidModelResponse();
      }
      return validateDraft(JSON.parse(choice.message.content));
    } catch (error) {
      if (signal.aborted) {
        throw new ApiError(504, "AI_TIMEOUT", "Время ожидания GigaChat истекло. Можно заполнить карточку вручную.");
      }
      if (error instanceof ApiError) throw error;
      if (error instanceof SyntaxError) throw invalidModelResponse();
      throw new ApiError(503, "PROVIDER_UNAVAILABLE", "Не удалось связаться с GigaChat. Можно заполнить карточку вручную.");
    } finally {
      busy = false;
    }
  };
}

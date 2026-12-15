import { randomUUID } from "node:crypto";
import { ApiError, invalidModelResponse } from "./errors.js";
import { postToGigaChat } from "./gigachat-https.js";
import { extractionPrompt, subscriptionSchema, validateDraft } from "./subscription.js";

export const defaultModel = "GigaChat-2-Max";
const oauthUrl = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth";
const chatUrl = "https://api.giga.chat/v1/chat/completions";

async function checkStatus(response, stage) {
  if (response.ok) return;
  await response.body?.cancel();
  const diagnostic = stage + " — провайдер вернул HTTP " + response.status + ".";
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    throw new ApiError(429, "PROVIDER_BUSY", "Достигнут лимит GigaChat. Повторите запрос позже.",
      Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 5, diagnostic);
  }
  if ([400, 401, 403].includes(response.status)) {
    throw new ApiError(503, "PROVIDER_REJECTED", "GigaChat отклонил запрос. Проверьте доступ и настройки модели на сервере.",
      undefined, diagnostic);
  }
  throw new ApiError(503, "PROVIDER_UNAVAILABLE", "GigaChat временно недоступен. Можно заполнить карточку вручную.",
    undefined, diagnostic);
}

function parseJson(text, field) {
  if (!text.trim()) throw invalidModelResponse(field + " — пустой ответ.");
  try {
    return JSON.parse(text);
  } catch (error) {
    // Текст ошибки V8 может включать часть тела ответа, в том числе OAuth-токен.
    const position = error.message.match(/\bposition (\d+)/)?.[1];
    const location = position ? ", позиция " + position : "";
    throw invalidModelResponse(field + " — некорректный JSON" + location + ".");
  }
}

export function createGigaChatParser({
  credentials = process.env.GIGACHAT_CREDENTIALS?.trim(),
  model = process.env.GIGACHAT_MODEL || defaultModel,
  fetchImpl = postToGigaChat,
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
    await checkStatus(response, "OAuth");
    const result = parseJson(await response.text(), "OAuth, тело HTTP-ответа");
    if (typeof result?.access_token !== "string" || !result.access_token) {
      throw invalidModelResponse("OAuth, access_token — отсутствует непустая строка токена.");
    }
    if (!Number.isFinite(result.expires_at)) {
      throw invalidModelResponse("OAuth, expires_at — ожидалось время истечения токена в миллисекундах.");
    }
    if (result.expires_at <= Date.now()) {
      throw invalidModelResponse("OAuth, expires_at — срок полученного токена уже истёк.");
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
    let stage = "OAuth";
    busy = true;
    try {
      const body = JSON.stringify({
        model,
        messages: [{ role: "system", content: extractionPrompt(referenceTime()) }, { role: "user", content: text }],
        response_format: { type: "json_schema", schema: subscriptionSchema, strict: true },
        temperature: 0.1,
        max_tokens: 300,
      });
      async function generate() {
        stage = "OAuth";
        const bearer = await accessToken(signal);
        stage = "Генерация";
        return completion(bearer, body, signal);
      }
      let response = await generate();
      if (response.status === 401) {
        await response.body?.cancel();
        token = undefined;
        response = await generate();
        if (response.status === 401) token = undefined;
      }
      await checkStatus(response, stage);
      const data = parseJson(await response.text(), "Генерация, тело HTTP-ответа");
      const choice = data?.choices?.[0];
      if (!choice) throw invalidModelResponse("Генерация — в ответе отсутствует choices[0].");
      if (typeof choice.finish_reason !== "string") {
        throw invalidModelResponse("choices[0].finish_reason — отсутствует строка с причиной завершения.");
      }
      if (choice.finish_reason !== "stop") {
        const reason = /^[a-zA-Z0-9_-]{1,48}$/.test(choice.finish_reason) ? choice.finish_reason : "(неизвестное значение)";
        throw invalidModelResponse("Генерация завершилась с finish_reason=" + reason + ", ожидалось stop.");
      }
      if (typeof choice.message?.content !== "string") {
        throw invalidModelResponse("choices[0].message.content — ожидалась строка с JSON карточки.");
      }
      return validateDraft(parseJson(choice.message.content, "choices[0].message.content"));
    } catch (error) {
      if (signal.aborted) {
        throw new ApiError(504, "AI_TIMEOUT", "Время ожидания GigaChat истекло. Можно заполнить карточку вручную.",
          undefined, stage + " — истёк общий таймаут " + timeoutMs + " мс.");
      }
      if (error instanceof ApiError) throw error;
      const code = error.cause?.code ?? error.code;
      const systemCode = typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code) ? " (" + code + ")" : "";
      throw new ApiError(503, "PROVIDER_UNAVAILABLE", "Не удалось связаться с GigaChat. Можно заполнить карточку вручную.",
        undefined, stage + " — ошибка соединения" + systemCode + ".");
    } finally {
      busy = false;
    }
  };
}

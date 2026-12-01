import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { createGigaChatParser, defaultModel } from "../src/gigachat.js";
import { subscriptionSchema } from "../src/subscription.js";

async function evaluate() {
  if (!process.env.GIGACHAT_CREDENTIALS?.trim()) {
    console.error("Для проверки на реальной модели задайте GIGACHAT_CREDENTIALS в .env.");
    process.exitCode = 1;
    return;
  }
  const file = new URL("../examples/evaluation.json", import.meta.url);
  const { referenceTime, cases } = JSON.parse(await readFile(file, "utf8"));
  const model = process.env.GIGACHAT_MODEL || defaultModel;
  const parse = createGigaChatParser({ model, referenceTime: () => new Date(referenceTime) });
  console.log("Модель %s. Контрольных фраз — %d.", model, cases.length);
  const fields = subscriptionSchema.required;
  let correctFields = 0;
  let correctCards = 0;
  let failedRequests = 0;

  for (const [index, { text, expected }] of cases.entries()) {
    const start = performance.now();
    console.log("\n%d. %s", index + 1, text);
    try {
      const actual = await parse(text);
      console.log("Ответ (%d мс): %s", Math.round(performance.now() - start), JSON.stringify(actual));
      const differences = fields.filter((field) => !isDeepStrictEqual(actual[field], expected[field]));
      correctFields += fields.length - differences.length;
      if (differences.length === 0) correctCards++;
      for (const field of differences) console.log("  %s — ожидалось %s", field, JSON.stringify(expected[field]));
    } catch (error) {
      failedRequests++;
      console.log("Ошибка за %d мс [%s] — %s", Math.round(performance.now() - start),
        error.code ?? "ERROR", error.diagnostic ?? error.message);
    }
  }
  const totalFields = fields.length * cases.length;
  console.log("\nСовпало полей: %d/%d (%s%%). Карточек целиком: %d/%d. Ошибок запроса: %d.",
    correctFields, totalFields, (100 * correctFields / totalFields).toFixed(1), correctCards, cases.length, failedRequests);
  if (failedRequests > 0) process.exitCode = 1;
}

await evaluate();

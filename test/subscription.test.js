import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractionPrompt, validateDraft } from "../src/subscription.js";

const draft = {
  service: "Иви", amountRub: 399.95, nextChargeDate: "2028-02-29",
  period: { count: 3, unit: "month" }, category: "Фильмы",
};

test("черновик сохраняет копейки, високосную дату и период в несколько месяцев", () => {
  assert.deepEqual(validateDraft(draft), draft);
  assert.equal(validateDraft({ ...draft, amountRub: 0 }).amountRub, 0);
});

for (const [label, change] of [
  ["31 февраля", { nextChargeDate: "2027-02-31" }],
  ["неполную дату", { nextChargeDate: "12-01" }],
  ["отрицательную цену", { amountRub: -99 }],
  ["доли копейки", { amountRub: 0.001 }],
  ["строку вместо цены", { amountRub: "399 рублей" }],
  ["отдельное поле валюты", { currency: "RUB" }],
  ["пустое название", { service: "  " }],
  ["неизвестную категорию", { category: "Кинотеатр" }],
  ["нулевой интервал", { period: { count: 0, unit: "week" } }],
  ["произвольную единицу периода", { period: { count: 1, unit: "quarter" } }],
]) {
  test("проверка отклоняет " + label, () => {
    assert.throws(() => validateDraft({ ...draft, ...change }), { code: "INVALID_MODEL_RESPONSE" });
  });
}

test("отсутствующее свойство и явное null различаются", () => {
  const { period, ...missingPeriod } = draft;
  assert.throws(() => validateDraft(missingPeriod), { code: "INVALID_MODEL_RESPONSE" });
  assert.equal(validateDraft({ ...draft, period: null }).period, null);
});

test("дата для относительных выражений соответствует московской полуночи", () => {
  assert.match(extractionPrompt(new Date("2026-12-31T20:59:59Z")), /2026-12-31/);
  assert.match(extractionPrompt(new Date("2026-12-31T21:00:00Z")), /2027-01-01/);
});

test("все эталонные карточки для ручной оценки удовлетворяют контракту", async () => {
  const file = new URL("../examples/evaluation.json", import.meta.url);
  const { cases } = JSON.parse(await readFile(file, "utf8"));
  assert.ok(cases.length >= 10);
  for (const { expected } of cases) assert.deepEqual(validateDraft(expected), expected);
});

export const categories = [
  "Музыка", "Фильмы", "Игры", "Образование", "Облако",
  "Связь", "Программы", "Спорт", "Другое",
];
const units = ["day", "week", "month", "year"];
const periodProperties = {
  count: { type: "integer", minimum: 1 },
  unit: { type: "string", enum: units },
};
const properties = {
  service: { type: ["string", "null"], description: "Название подписки или сервиса." },
  amountRub: { type: ["number", "null"], description: "Цена одного списания в рублях, включая копейки." },
  nextChargeDate: { type: ["string", "null"], description: "Ближайшая дата списания в формате YYYY-MM-DD." },
  period: {
    anyOf: [
      { type: "object", properties: periodProperties, required: Object.keys(periodProperties), additionalProperties: false },
      { type: "null" },
    ],
  },
  category: { type: "string", enum: categories },
};

export const subscriptionSchema = {
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
};

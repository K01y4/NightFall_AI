export class ApiError extends Error {
  constructor(status, code, message, retryAfter) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function invalidModelResponse() {
  return new ApiError(502, "INVALID_MODEL_RESPONSE", "Не удалось разобрать ответ модели. Заполните карточку вручную или повторите запрос.");
}

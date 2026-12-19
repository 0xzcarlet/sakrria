export class AppError extends Error {
  constructor(
    message: string,
    public exitCode = 1,
    public retryable = false,
    public retryAfter = 0,
  ) {
    super(message);
  }
}

export function assert(condition: unknown, message: string, code = 2): asserts condition {
  if (!condition) throw new AppError(message, code);
}

export type FieldErrors = Record<string, string[]>;

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly title: string,
    public readonly errors?: FieldErrors,
  ) {
    super(title);
    this.name = 'HttpError';
  }
}

export function problemDetailsBody(status: number, title: string, errors?: FieldErrors) {
  return {
    title,
    status,
    ...(errors ? { errors } : {}),
  };
}

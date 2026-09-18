export class NotFoundError extends Error {
  readonly code = "not_found" as const;
  constructor(message = "Not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class BadRequestError extends Error {
  readonly code = "invalid_request" as const;
  readonly statusCode = 400 as const;

  constructor(message = "Invalid request") {
    super(message);
    this.name = "BadRequestError";
  }
}

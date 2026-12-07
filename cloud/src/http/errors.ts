import { ValidationError } from "../domain/validation.js";

export interface ApiErrorDetails {
  [key: string]: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: ApiErrorDetails;

  constructor(status: number, code: string, message: string, details?: ApiErrorDetails) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    if (details) {
      this.details = details;
    }
  }
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  if (error instanceof ValidationError) {
    return new ApiError(400, error.code, error.message);
  }
  if (isSqliteConstraintError(error)) {
    return new ApiError(409, "CONFLICT", "The requested state conflicts with an existing record");
  }
  return new ApiError(500, "INTERNAL_ERROR", "The server could not complete the request");
}

function isSqliteConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return /(?:constraint failed|unique constraint|SQLITE_CONSTRAINT)/iu.test(error.message);
}

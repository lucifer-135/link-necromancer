/**
 * API error shape: every error response is `{ code, message }` with
 * `Cache-Control: no-store`. No stack traces, upstream bodies or long echoed input.
 */

export const MAX_MESSAGE_CHARS = 200;

/** An error with an HTTP status and a stable code, safe to send to the client. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Readonly<Record<string, string>>;

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/** Cuts a value that may echo client input to at most 200 characters. */
export function cutInput(value: string, max = MAX_MESSAGE_CHARS): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

/** A JSON response with `Cache-Control: no-store`. */
export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/** An error response carrying only `{ code, message }`. */
export function errorResponse(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return jsonResponse({ code: cutInput(code, 64), message: cutInput(message) }, status, headers);
}

/** Maps any thrown value to a response; anything that is not an HttpError becomes a bare 500. */
export function toErrorResponse(err: unknown): Response {
  if (err instanceof HttpError)
    return errorResponse(err.status, err.code, err.message, { ...err.headers });
  return errorResponse(500, "internal", "Something went wrong on the server.");
}

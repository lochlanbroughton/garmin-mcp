import { GarminError, type GarminErrorCode } from "../garmin/client.ts";

export type ToolErrorCode = GarminErrorCode | "RANGE_TOO_LARGE" | "INTERNAL";

const FIX: Record<ToolErrorCode, string> = {
  KEY_INVALID: "The Garmin Personal API key was rejected or is missing. Create a new key in Garmin Connect and upload it at /admin on this server.",
  KEY_EXPIRED: "The Garmin Personal API key has expired. Create a new key in Garmin Connect and upload it at /admin.",
  RATE_LIMITED: "Garmin is rate limiting this server. Do not retry until retry_after_sec has passed; cached data may still be available with a narrower request.",
  NOT_FOUND: "Garmin has no data for this id or date. Check the id (use garmin_activities_search) or try another date.",
  BACKEND_UNAVAILABLE: "Garmin's API is unavailable right now. Try again in a few minutes.",
  BAD_PARAMS: "Fix the arguments as described and call again.",
  SCHEMA_MISMATCH: "Garmin returned an unexpected shape. Report this; try response_format 'detailed' for raw fields.",
  RANGE_TOO_LARGE: "Narrow the date range and call again.",
  INTERNAL: "Unexpected server error. Try again; if it persists, check the server logs.",
};

export interface ToolErrorPayload {
  error: { code: ToolErrorCode; message: string; fix: string; retry_after_sec?: number };
}

export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

export function toErrorPayload(e: unknown): ToolErrorPayload {
  if (e instanceof ToolError)
    return { error: { code: e.code, message: e.message, fix: FIX[e.code], ...(e.retryAfterSec ? { retry_after_sec: e.retryAfterSec } : {}) } };
  if (e instanceof GarminError)
    return {
      error: {
        code: e.code,
        message: e.message,
        fix: FIX[e.code],
        ...(e.details.retryAfterSec ? { retry_after_sec: e.details.retryAfterSec } : {}),
      },
    };
  return { error: { code: "INTERNAL", message: "Internal error", fix: FIX.INTERNAL } };
}

// Whose fault a failed model call is. Only the service's own problems are worth trying again.
export type FailureKind = "busy" | "server_error" | "timeout" | "connection" | "daily_allowance_used" | "our_request";

const RETRYABLE: ReadonlySet<FailureKind> = new Set(["busy", "server_error", "timeout", "connection"]);

export class ModelCallError extends Error {
  readonly kind: FailureKind;
  readonly requestId: string | undefined;

  constructor(kind: FailureKind, message: string, requestId?: string) {
    super(message);
    this.name = "ModelCallError";
    this.kind = kind;
    this.requestId = requestId;
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.kind);
  }
}

// Cloudflare's internal code for "you have used up your daily free allocation". Waiting seconds doesn't help.
const DAILY_ALLOWANCE_CODE = /"code":\s*3036\b|daily free allocation/i;

export function kindOfStatus(status: number, body: string): FailureKind {
  if (status === 429) return DAILY_ALLOWANCE_CODE.test(body) ? "daily_allowance_used" : "busy";
  if (status === 408) return "timeout";
  if (status >= 500) return "server_error";
  return "our_request";
}

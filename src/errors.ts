import { Code, ConnectError } from "@connectrpc/connect";

export interface Violation {
  field: string;
  rule: string;
  message: string;
}

export interface BillingErrorInit {
  message: string;
  code: string;
  httpStatus?: number;
  reason?: string;
  violations?: Violation[];
  requestId?: string;
  cause?: unknown;
}

export class BillingError extends Error {
  readonly code: string;
  readonly httpStatus: number | undefined;
  /** google.rpc.ErrorInfo reason: an i18n key such as billingInsufficientFunds. */
  readonly reason: string | undefined;
  readonly violations: Violation[];
  readonly requestId: string | undefined;

  constructor(init: BillingErrorInit) {
    super(init.message, { cause: init.cause });
    this.name = "BillingError";
    this.code = init.code;
    this.httpStatus = init.httpStatus;
    this.reason = init.reason;
    this.violations = init.violations ?? [];
    this.requestId = init.requestId;
  }
}

export class AuthenticationError extends BillingError {}

export class ValidationError extends BillingError {}

export class InsufficientFundsError extends BillingError {}

export class IdempotencyConflictError extends BillingError {}

export class RateLimitedError extends BillingError {
  /** Seconds to wait, from Retry-After, when the server sent it. */
  readonly retryAfter: number | undefined;

  constructor(init: BillingErrorInit & { retryAfter?: number }) {
    super(init);
    this.retryAfter = init.retryAfter;
  }
}

type DebugObject = Record<string, unknown>;

const detailDebug = (error: ConnectError, type: string): DebugObject | undefined => {
  for (const detail of error.details) {
    if ("type" in detail && detail.type === type) {
      return (detail.debug ?? undefined) as DebugObject | undefined;
    }
  }
  return undefined;
};

const codeName = (code: Code): string =>
  (Code[code] ?? "Unknown").replace(/[A-Z]/g, (c, i: number) => (i ? "_" : "") + c.toLowerCase());

const violationsOf = (debug: DebugObject | undefined): Violation[] => {
  const list = (debug?.violations ?? []) as Array<{
    field?: { elements?: Array<{ fieldName?: string }> };
    ruleId?: string;
    message?: string;
  }>;
  return list.map((v) => ({
    field: (v.field?.elements ?? []).map((e) => e.fieldName ?? "").join("."),
    rule: v.ruleId ?? "",
    message: v.message ?? "",
  }));
};

/** Maps any error from a call to BillingError; subclasses for the frequent cases. */
export function toBillingError(err: unknown): BillingError {
  if (err instanceof BillingError) {
    return err;
  }
  const error = ConnectError.from(err);
  const code = codeName(error.code);
  const reason = detailDebug(error, "google.rpc.ErrorInfo")?.reason;
  const init: BillingErrorInit = {
    message: error.rawMessage,
    code,
    httpStatus: Number(error.metadata.get("sm-http-status")) || undefined,
    reason: typeof reason === "string" ? reason : undefined,
    violations: violationsOf(detailDebug(error, "buf.validate.Violations")),
    requestId: error.metadata.get("x-request-id") ?? undefined,
    cause: error,
  };
  if (code === "unauthenticated") {
    return new AuthenticationError(init);
  }
  if (code === "resource_exhausted") {
    const seconds = Number(error.metadata.get("retry-after"));
    return new RateLimitedError({ ...init, retryAfter: Number.isFinite(seconds) ? seconds : undefined });
  }
  if (init.reason === "billingInsufficientFunds") {
    return new InsufficientFundsError(init);
  }
  if (init.reason === "billingIdempotencyConflict") {
    return new IdempotencyConflictError(init);
  }
  if (code === "invalid_argument") {
    return new ValidationError(init);
  }
  return new BillingError(init);
}

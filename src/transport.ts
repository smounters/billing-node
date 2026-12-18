import { bytesOf, signRequest } from "./sign.js";

const RETRY_STATUS = new Set([429, 502, 503, 504]);
const READ_METHOD = /^(Get|List)/;

const CODE_BY_STATUS: Record<number, string> = {
  400: "invalid_argument",
  401: "unauthenticated",
  403: "permission_denied",
  404: "not_found",
  409: "aborted",
  429: "resource_exhausted",
  499: "canceled",
  500: "internal",
  501: "unimplemented",
  502: "unavailable",
  503: "unavailable",
  504: "deadline_exceeded",
};

export interface SigningFetchOptions {
  apiKey: string;
  secret: string;
  maxRetries: number;
  /** Underlying fetch; defaults to globalThis.fetch. */
  fetch?: typeof globalThis.fetch;
  userAgent?: string;
}

const sleep = (ms: number, signal?: AbortSignal | null): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** Full jitter: a random delay up to base * 2^attempt, capped at 8 s. */
const backoffMs = (attempt: number): number => Math.random() * Math.min(8000, 500 * 2 ** attempt);

const retryAfterMs = (res: Response): number | undefined => {
  const value = res.headers.get("retry-after");
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return Math.max(0, seconds) * 1000;
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
};

/** Non-JSON error bodies (proxies, gateways) become Connect errors; the HTTP status travels in sm-http-status. */
async function connectErrorResponse(res: Response): Promise<Response> {
  const headers = new Headers(res.headers);
  headers.set("sm-http-status", String(res.status));
  if (res.headers.get("content-type")?.includes("json")) {
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
  const text = (await res.text()).trim();
  headers.set("content-type", "application/json");
  const body = JSON.stringify({
    code: CODE_BY_STATUS[res.status] ?? "unknown",
    message: text || res.statusText || `HTTP ${res.status}`,
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}

const hasIdempotencyKey = (body: Uint8Array): boolean => {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { idempotencyKey?: unknown };
    return typeof parsed.idempotencyKey === "string" && parsed.idempotencyKey !== "";
  } catch {
    return false;
  }
};

/** Signs every POST over its exact body bytes and retries the safe cases; each attempt is re-signed. */
export function createSigningFetch(options: SigningFetchOptions): typeof globalThis.fetch {
  const underlying = options.fetch ?? globalThis.fetch;

  const send = async (input: string, init: RequestInit | undefined, procedure: string, body: Uint8Array) => {
    const signature = await signRequest({ secret: options.secret, procedure, body });
    const headers = new Headers(init?.headers);
    headers.set("sm-api-key", options.apiKey);
    headers.set("sm-timestamp", signature["sm-timestamp"]);
    headers.set("sm-nonce", signature["sm-nonce"]);
    headers.set("sm-signature", signature["sm-signature"]);
    if (options.userAgent) {
      headers.set("user-agent", options.userAgent);
    }
    return underlying(input, { ...init, headers });
  };

  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const procedure = url.slice(url.indexOf("/rpc/") + "/rpc/".length);
    const method = procedure.slice(procedure.lastIndexOf("/") + 1);
    const body = bytesOf((init?.body as string | Uint8Array | undefined) ?? "");
    const retryable = READ_METHOD.test(method) || hasIdempotencyKey(body);
    const signal = init?.signal;

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await send(url, init, procedure, body);
      } catch (err) {
        if (!retryable || attempt >= options.maxRetries || signal?.aborted) {
          throw err;
        }
        await sleep(backoffMs(attempt), signal);
        continue;
      }
      if (!retryable || attempt >= options.maxRetries || !RETRY_STATUS.has(res.status)) {
        return res.ok ? res : connectErrorResponse(res);
      }
      const wait = (res.status === 429 ? retryAfterMs(res) : undefined) ?? backoffMs(attempt);
      await res.body?.cancel();
      await sleep(wait, signal);
    }
  };
}

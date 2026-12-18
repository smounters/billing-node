import { bytesOf, hmacHex } from "./sign.js";

export interface WebhookEvent<T = unknown> {
  id: string;
  type: string;
  createdAt: string;
  data: T;
}

export class WebhookSignatureError extends Error {
  constructor(message = "invalid webhook signature") {
    super(message);
    this.name = "WebhookSignatureError";
  }
}

export class WebhookTimestampError extends Error {
  constructor(message = "webhook timestamp is outside the tolerance") {
    super(message);
    this.name = "WebhookTimestampError";
  }
}

export interface VerifyWebhookOptions {
  /** The raw request body, exactly as received. */
  rawBody: string | Uint8Array;
  secret: string;
  /** Request headers (Headers or a plain object); id, timestamp and signature may be given directly instead. */
  headers?: Headers | Record<string, string | undefined>;
  id?: string;
  timestamp?: string | number;
  signature?: string;
  toleranceSeconds?: number;
  /** Unix seconds; defaults to now. */
  now?: number;
}

const headerValue = (headers: VerifyWebhookOptions["headers"], name: string): string | undefined => {
  if (!headers) {
    return undefined;
  }
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  return headers[name];
};

const sameText = (a: string, b: string): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

const SIGNATURE = /^v1=[0-9a-f]{64}$/;
const DIGITS = /^\d+$/;

/** Checks the signature over the raw body, then the age of the event. Returns the parsed event. */
export async function verifyWebhook<T = unknown>(options: VerifyWebhookOptions): Promise<WebhookEvent<T>> {
  const id = options.id ?? headerValue(options.headers, "sm-webhook-id");
  const timestamp = String(options.timestamp ?? headerValue(options.headers, "sm-webhook-timestamp") ?? "");
  const signature = options.signature ?? headerValue(options.headers, "sm-webhook-signature") ?? "";
  if (!id || !SIGNATURE.test(signature)) {
    throw new WebhookSignatureError();
  }
  const body = bytesOf(options.rawBody);
  const prefix = bytesOf(`${id}.${timestamp}.`);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);
  if (!sameText(`v1=${await hmacHex(options.secret, signed)}`, signature)) {
    throw new WebhookSignatureError();
  }

  if (!DIGITS.test(timestamp)) {
    throw new WebhookTimestampError("webhook timestamp is missing or malformed");
  }
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > (options.toleranceSeconds ?? 300)) {
    throw new WebhookTimestampError();
  }

  const event = JSON.parse(new TextDecoder().decode(body)) as {
    id: string;
    type: string;
    created_at: string;
    data: T;
  };
  return { id: event.id, type: event.type, createdAt: event.created_at, data: event.data };
}

export const webhooks = { verify: verifyWebhook };

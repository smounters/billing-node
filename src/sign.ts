const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function bytesOf(body: string | Uint8Array): Uint8Array {
  return typeof body === "string" ? encoder.encode(body) : body;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", data));
}

export async function hmacHex(secret: string, message: string | Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return toHex(await crypto.subtle.sign("HMAC", key, bytesOf(message)));
}

export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export interface SignRequestOptions {
  secret: string;
  /** "<service>/<method>", e.g. rpc.v1.billing.CustomerService/ListCustomers */
  procedure: string;
  body: string | Uint8Array;
  timestamp?: number | string;
  nonce?: string;
}

export interface RequestSignature {
  "sm-timestamp": string;
  "sm-nonce": string;
  "sm-signature": string;
}

/** Signature headers for one POST. The body must be the exact bytes sent. */
export async function signRequest(options: SignRequestOptions): Promise<RequestSignature> {
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const nonce = options.nonce ?? newNonce();
  const stringToSign = `${timestamp}\n${nonce}\n${options.procedure}\n${await sha256Hex(bytesOf(options.body))}`;
  return {
    "sm-timestamp": timestamp,
    "sm-nonce": nonce,
    "sm-signature": await hmacHex(options.secret, stringToSign),
  };
}

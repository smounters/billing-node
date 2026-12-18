// Runs against the built dist/: no test framework, so it works on Node, Bun and Deno alike.
import { readFile } from "node:fs/promises";
import process from "node:process";
import { signRequest, verifyWebhook } from "../dist/index.js";

const vectors = JSON.parse(await readFile(new URL("./vectors.json", import.meta.url), "utf8"));
let failures = 0;

for (const v of vectors.request_signing) {
  const sig = await signRequest({
    secret: v.secret,
    procedure: v.procedure,
    body: v.body,
    timestamp: v.timestamp,
    nonce: v.nonce,
  });
  if (sig["sm-signature"] !== v.signature) {
    failures++;
    console.error(`FAIL request signing ${v.nonce}`);
  }
}

for (const c of vectors.webhook_signing.cases) {
  const run = verifyWebhook({
    rawBody: c.body,
    secret: c.secret,
    headers: { "sm-webhook-id": c.id, "sm-webhook-timestamp": String(c.timestamp), "sm-webhook-signature": c.header },
    now: c.now,
  });
  const outcome = await run.then(
    () => "valid",
    (err) => (err.name === "WebhookTimestampError" ? "expired" : "invalid"),
  );
  if (outcome !== c.expected) {
    failures++;
    console.error(`FAIL webhook ${c.name}: got ${outcome}`);
  }
}

const total = vectors.request_signing.length + vectors.webhook_signing.cases.length;
console.log(
  `smoke: ${total - failures}/${total} vectors ok on ${globalThis.Deno ? "deno" : globalThis.Bun ? "bun" : "node"}`,
);
process.exitCode = failures === 0 ? 0 : 1;

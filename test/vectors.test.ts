import { describe, expect, it } from "vitest";
import {
  BillingClient,
  signRequest,
  verifyWebhook,
  WebhookSignatureError,
  WebhookTimestampError,
} from "../src/index.js";
import vectors from "./vectors.json";

describe("request signing vectors", () => {
  for (const v of vectors.request_signing) {
    it(`signs ${v.procedure} (nonce ${v.nonce})`, async () => {
      const sig = await signRequest({
        secret: v.secret,
        procedure: v.procedure,
        body: v.body,
        timestamp: v.timestamp,
        nonce: v.nonce,
      });
      expect(sig["sm-timestamp"]).toBe(v.headers["sm-timestamp"]);
      expect(sig["sm-nonce"]).toBe(v.headers["sm-nonce"]);
      expect(sig["sm-signature"]).toBe(v.signature);
    });
  }
});

describe("webhook signing vectors", () => {
  for (const c of vectors.webhook_signing.cases) {
    it(`${c.name} -> ${c.expected}`, async () => {
      const run = verifyWebhook({
        rawBody: c.body,
        secret: c.secret,
        headers: {
          "sm-webhook-id": c.id,
          "sm-webhook-timestamp": String(c.timestamp),
          "sm-webhook-signature": c.header,
        },
        toleranceSeconds: vectors.webhook_signing.tolerance_seconds,
        now: c.now,
      });
      if (c.expected === "valid") {
        await expect(run).resolves.toMatchObject({ id: c.id, type: "payment.recorded" });
      } else if (c.expected === "expired") {
        await expect(run).rejects.toBeInstanceOf(WebhookTimestampError);
      } else {
        await expect(run).rejects.toBeInstanceOf(WebhookSignatureError);
      }
    });
  }
});

describe("error vectors", () => {
  for (const v of vectors.errors) {
    it(`${v.name} -> ${v.expected.code}`, async () => {
      const client = new BillingClient({
        apiKey: "smk_test_vectorkey01",
        secret: "test_secret_vector_0001",
        maxRetries: 0,
        fetch: async () => new Response(v.body, { status: v.http_status, headers: { "content-type": v.content_type } }),
      });
      const err = await client.customers.listCustomers({}).catch((e: unknown) => e);
      expect(err).toMatchObject({
        name: "BillingError",
        code: v.expected.code,
        message: v.expected.message,
        httpStatus: v.http_status,
        violations: v.expected.violations,
      });
      expect((err as { reason?: string }).reason ?? null).toBe(v.expected.reason);
    });
  }
});

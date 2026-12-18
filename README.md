# @smounters/billing

Official SMounters Billing SDK for Node.js, Bun, Deno and Cloudflare Workers (TypeScript, ESM and CJS).
Documentation: <https://docs.smounters.com>.

> **Server only.** The API secret signs every request. Never put it in a browser, a mobile app or a log.
> The SDK warns once in a browser, but that is not protection.

## Install

```sh
npm install @smounters/billing
```

Requires Node.js 20 or newer. The same package runs on Bun, Deno and Workers: it uses only `fetch` and Web Crypto.

## Quick start

```ts
import { BillingClient, BillingPaymentPurpose } from "@smounters/billing";

const billing = new BillingClient({
  apiKey: process.env.SMOUNTERS_API_KEY ?? "",
  secret: process.env.SMOUNTERS_SECRET ?? "",
});

// Create a customer (externalId is your own user id).
const created = await billing.customers.createCustomer({
  customer: { externalId: "user-42", email: "ann@example.com" },
});
const customerId = created.customer?.id ?? "";

// Record a payment that tops up the balance.
await billing.customers.recordCustomerPayment({
  customerId,
  amount: { amount: "10.50", currency: "USD" },
  purpose: BillingPaymentPurpose.BALANCE,
  externalId: "pay-1001", // your payment id, required
});

// Charge a usage cost from the balance; externalRef is your own reference.
await billing.customers.chargeUsage({
  customerId,
  cost: { cost: { case: "amount", value: { amount: "0.25", currency: "USD" } } },
  externalRef: "job-123",
});

// Catalog reads.
const plans = await billing.catalog.listPlans({});
```

Money is always a string: `"10.50"`, never a number.

### Keys, URLs and test mode

- `apiKey` is `smk_...`; a key with the `smk_test_` prefix works in test mode (test customers, test limits).
- `baseUrl` defaults to `https://api.smounters.com`. Use `https://dev-api.smounters.com` for the dev stand.
- `timeout` (default 30 s) covers a call with its retries. `maxRetries` (default 3) applies to safe retries only.

### Idempotency and retries

Every call that has an `idempotencyKey` field gets a UUIDv7 key from the SDK, and retries reuse it.
Reads (`Get*`, `List*`) are retried on 429, 502, 503, 504 and network errors, with `Retry-After` honoured
and exponential backoff with jitter. Writes without a key are never retried.
Every attempt is signed again with a new timestamp and nonce.

## Errors

All failures are `BillingError` (`code`, `reason`, `violations`, `httpStatus`, `requestId`).
Frequent cases have their own classes:

```ts
import {
  AuthenticationError,
  BillingError,
  IdempotencyConflictError,
  InsufficientFundsError,
  RateLimitedError,
  ValidationError,
} from "@smounters/billing";

try {
  await billing.customers.chargeUsage({ customerId, cost, externalRef: "job-123" });
} catch (err) {
  if (err instanceof InsufficientFundsError) {
    // not enough balance
  } else if (err instanceof RateLimitedError) {
    console.log("retry after", err.retryAfter, "s");
  } else if (err instanceof ValidationError) {
    console.log(err.violations); // [{ field, rule, message }]
  } else if (err instanceof BillingError) {
    console.log(err.code, err.reason, err.requestId);
  }
}
```

`reason` is an i18n key (for example `billingInsufficientFunds`). `AuthenticationError` means a bad key or signature.

## Pagination

```ts
import { paginate } from "@smounters/billing";

for await (const customer of paginate(billing.customers.listCustomers, { query: { page: { limit: 100 } } })) {
  console.log(customer.externalId);
}
```

Offset lists stop at `result.page.total`; keyset lists (audit, ledger, deliveries) follow `result.page.nextToken`.

## Webhooks

Each endpoint has its own secret, shown once when the endpoint is created. Verify the raw body before parsing it.

Hono:

```ts
import { Hono } from "hono";
import { verifyWebhook, WebhookSignatureError, WebhookTimestampError } from "@smounters/billing";

const app = new Hono();

app.post("/webhooks/smounters", async (c) => {
  const rawBody = await c.req.text();
  try {
    const event = await verifyWebhook({
      rawBody,
      headers: c.req.raw.headers,
      secret: process.env.SMOUNTERS_WEBHOOK_SECRET ?? "",
    });
    if (event.type === "payment.recorded") {
      // handle event.data; deduplicate by event.id
    }
    return c.text("ok");
  } catch (err) {
    if (err instanceof WebhookSignatureError || err instanceof WebhookTimestampError) {
      return c.text("invalid", 400);
    }
    throw err;
  }
});

export default app;
```

Express (the raw body is needed, so do not use `express.json()` on this route):

```ts
import express from "express";
import { verifyWebhook } from "@smounters/billing";

const app = express();

app.post("/webhooks/smounters", express.raw({ type: "application/json" }), async (req, res) => {
  try {
    const event = await verifyWebhook({
      rawBody: req.body,
      headers: req.headers as Record<string, string>,
      secret: process.env.SMOUNTERS_WEBHOOK_SECRET ?? "",
    });
    res.send("ok");
  } catch {
    res.status(400).send("invalid");
  }
});
```

The signature covers `id.timestamp.body`; events older than 300 s are rejected (`toleranceSeconds`).

## Tests

```sh
npm test          # vitest: signing, webhook and error vectors, retries (no network)
node test/smoke.mjs  # the same vectors against dist/, also with bun and deno
```

The live scenario (`test/live.mjs`) runs against the dev server on a schedule and on demand (Actions → live).
It needs the repo secrets `BILLING_API_KEY`, `BILLING_API_SECRET` and `BILLING_BASE_URL`; without them it is skipped.
Locally: `npm run build && BILLING_API_KEY=... BILLING_API_SECRET=... BILLING_BASE_URL=https://dev-api.smounters.com npm run live`.

## Development

Generated code in `src/gen` comes from the SMounters proto: `npm run gen -- <path-to-smounters-apps>` (needs `buf`).
Do not edit it by hand.

## License

MIT

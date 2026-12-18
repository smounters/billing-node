import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AuthenticationError,
  BillingClient,
  BillingError,
  IdempotencyConflictError,
  InsufficientFundsError,
  paginate,
  RateLimitedError,
  ValidationError,
} from "../src/index.js";

const KEY = "smk_test_vectorkey01";
const SECRET = "test_secret_vector_0001";
const UUID = "0190f3a2-7b1c-7d2e-8f3a-000000000001";
const JSON_HEADERS = { "content-type": "application/json" };

type Stub = Response | Error | ((req: { url: string; headers: Headers; body: string }) => Response);

/** Fake server: answers the queued stubs in order and records every request. */
function stubFetch(...queue: Stub[]) {
  const calls: { url: string; headers: Headers; body: string }[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : raw ? new TextDecoder().decode(raw as Uint8Array) : "";
    const call = { url: String(input), headers: new Headers(init?.headers), body };
    calls.push(call);
    const next = queue.shift() ?? new Response("{}", { status: 200, headers: JSON_HEADERS });
    if (next instanceof Error) {
      throw next;
    }
    return typeof next === "function" ? next(call) : next;
  });
  return { fetch, calls };
}

const client = (fetch: typeof globalThis.fetch, maxRetries = 3) =>
  new BillingClient({ apiKey: KEY, secret: SECRET, fetch, maxRetries });

const ok = (body = "{}") => new Response(body, { status: 200, headers: JSON_HEADERS });
const failure = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { ...JSON_HEADERS, ...headers } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("signing", () => {
  it("sends the signature headers, the procedure and the user agent", async () => {
    const { fetch, calls } = stubFetch(ok());
    await client(fetch).customers.listCustomers({});
    const [call] = calls;
    expect(call?.url).toBe("https://api.smounters.com/rpc/rpc.v1.billing.CustomerService/ListCustomers");
    expect(call?.headers.get("sm-api-key")).toBe(KEY);
    expect(call?.headers.get("sm-signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(call?.headers.get("sm-nonce")).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(call?.headers.get("user-agent")).toBe("smounters-billing-node/0.1.0");
  });

  it("re-signs a retry with a new nonce and sends the same body", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { fetch, calls } = stubFetch(new Response("down", { status: 503 }), ok());
    await client(fetch).customers.listCustomers({});
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers.get("sm-nonce")).not.toBe(calls[0]?.headers.get("sm-nonce"));
    expect(calls[1]?.headers.get("sm-signature")).not.toBe(calls[0]?.headers.get("sm-signature"));
    expect(calls[1]?.body).toBe(calls[0]?.body);
  });
});

describe("retries", () => {
  it("retries a 503 on a read", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { fetch } = stubFetch(new Response("down", { status: 503 }), ok());
    await expect(client(fetch).customers.listCustomers({})).resolves.toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retries a network error on a read", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { fetch } = stubFetch(new TypeError("fetch failed"), ok());
    await expect(client(fetch).customers.listCustomers({})).resolves.toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("honours Retry-After on 429", async () => {
    const { fetch } = stubFetch(
      failure(429, '{"code":"resource_exhausted","message":"slow down"}', { "retry-after": "1" }),
      ok(),
    );
    const started = Date.now();
    await client(fetch).customers.listCustomers({});
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not retry a write without an idempotency key", async () => {
    const { fetch } = stubFetch(new Response("down", { status: 503 }));
    await expect(client(fetch).customers.blockCustomer({ customerId: UUID })).rejects.toBeInstanceOf(BillingError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries a write with an idempotency key and keeps the key", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { fetch, calls } = stubFetch(new Response("down", { status: 503 }), ok());
    await client(fetch).customers.recordCustomerPayment({
      customerId: UUID,
      amount: { amount: "10.50", currency: "USD" },
      purpose: 1,
    });
    expect(calls).toHaveLength(2);
    const key = JSON.parse(calls[0]?.body ?? "{}").idempotencyKey as string;
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(calls[1]?.body).toBe(calls[0]?.body);
  });

  it("throws the BillingError after maxRetries", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { fetch } = stubFetch(
      new Response("down", { status: 503 }),
      new Response("down", { status: 503 }),
      new Response("down", { status: 503 }),
    );
    const err = await client(fetch, 2)
      .customers.listCustomers({})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BillingError);
    expect(err).toMatchObject({ code: "unavailable", httpStatus: 503 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe("errors", () => {
  it("maps 429 to RateLimitedError with retryAfter", async () => {
    const { fetch } = stubFetch(failure(429, '{"code":"resource_exhausted","message":"slow"}', { "retry-after": "7" }));
    const err = await client(fetch, 0)
      .customers.listCustomers({})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err).toMatchObject({ retryAfter: 7, httpStatus: 429 });
  });

  it("maps unauthenticated to AuthenticationError", async () => {
    const { fetch } = stubFetch(failure(401, '{"code":"unauthenticated","message":"apiKeyInvalid"}'));
    await expect(client(fetch).customers.listCustomers({})).rejects.toBeInstanceOf(AuthenticationError);
  });

  it("maps invalid_argument to ValidationError with violations", async () => {
    const body = JSON.stringify({
      code: "invalid_argument",
      message: "bad",
      details: [],
    });
    const { fetch } = stubFetch(failure(400, body));
    await expect(client(fetch).customers.listCustomers({})).rejects.toBeInstanceOf(ValidationError);
  });

  it("maps billingInsufficientFunds and billingIdempotencyConflict by reason", async () => {
    const withReason = (reason: string) =>
      JSON.stringify({
        code: "failed_precondition",
        message: reason,
        details: [{ type: "google.rpc.ErrorInfo", value: "", debug: { reason, domain: "smounters" } }],
      });
    const first = stubFetch(failure(400, withReason("billingInsufficientFunds")));
    await expect(client(first.fetch).customers.chargeUsage({ customerId: UUID })).rejects.toBeInstanceOf(
      InsufficientFundsError,
    );
    const second = stubFetch(failure(409, withReason("billingIdempotencyConflict")));
    const err = await client(second.fetch)
      .customers.recordCustomerPayment({ customerId: UUID })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IdempotencyConflictError);
    expect(err).toMatchObject({ reason: "billingIdempotencyConflict" });
  });

  it("turns a non-JSON gateway error into a BillingError", async () => {
    const { fetch } = stubFetch(
      new Response("<html>bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }),
    );
    const err = await client(fetch, 0)
      .customers.getCustomer({ key: { case: "id", value: UUID } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BillingError);
    expect(err).toMatchObject({ code: "unavailable", httpStatus: 502 });
  });
});

describe("tolerant parsing", () => {
  it("ignores unknown fields and unknown enum values in a response", async () => {
    const body = JSON.stringify({
      items: [{ id: UUID, externalId: "c1", futureField: 42, blocks: [{ scope: "CUSTOMER_BLOCK_SCOPE_FUTURE" }] }],
      result: { page: { total: "1" } },
      newThing: true,
    });
    const { fetch } = stubFetch(ok(body));
    const res = await client(fetch).customers.listCustomers({});
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.externalId).toBe("c1");
  });
});

describe("paginate", () => {
  it("walks offset pages until the total", async () => {
    const all = Array.from({ length: 5 }, (_, i) => ({ id: String(i) }));
    const list = vi.fn(async (req: { query?: { page?: { offset?: bigint; limit?: number } } }) => {
      const offset = Number(req.query?.page?.offset ?? 0n);
      return { items: all.slice(offset, offset + 2), result: { page: { total: 5n } } };
    });
    const seen: string[] = [];
    for await (const item of paginate(list, { query: { page: { limit: 2 } } })) {
      seen.push(item.id);
    }
    expect(seen).toEqual(["0", "1", "2", "3", "4"]);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("follows keyset tokens", async () => {
    const pages: { items: { id: string }[]; result: { page: { nextToken?: string } } }[] = [
      { items: [{ id: "a" }], result: { page: { nextToken: "t1" } } },
      { items: [{ id: "b" }], result: { page: { nextToken: "t2" } } },
      { items: [{ id: "c" }], result: { page: {} } },
    ];
    const list = vi.fn(async (req: { query?: { page?: { token?: string } } }) => {
      const index = req.query?.page?.token === undefined ? 0 : req.query.page.token === "t1" ? 1 : 2;
      return pages[index] as (typeof pages)[number];
    });
    const seen: string[] = [];
    for await (const item of paginate(list, { query: { page: {} } })) {
      seen.push(item.id);
    }
    expect(seen).toEqual(["a", "b", "c"]);
  });
});

describe("catalog", () => {
  it("exposes only the three catalog reads", () => {
    const c = new BillingClient({ apiKey: KEY, secret: SECRET });
    expect(Object.keys(c.catalog).sort()).toEqual(["listPlans", "listServices", "listTopUpOffers"]);
  });
});

import { type Client, createClient, type Interceptor } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import { toBillingError } from "./errors.js";
import { BillingAdminService } from "./gen/rpc/v1/billing/admin_service_pb.js";
import { CustomerService } from "./gen/rpc/v1/billing/customers_pb.js";
import { createSigningFetch } from "./transport.js";
import { uuidv7 } from "./uuid.js";
import { VERSION } from "./version.js";

export interface BillingClientOptions {
  apiKey: string;
  /** Signing secret. Server-only: never ship it to a browser or a mobile app. */
  secret: string;
  baseUrl?: string;
  /** Milliseconds for a call, retries included. */
  timeout?: number;
  /** Underlying fetch, e.g. for tests or a custom runtime. */
  fetch?: typeof globalThis.fetch;
  /** Retries for reads and calls with an idempotency key. */
  maxRetries?: number;
}

export type CatalogClient = Pick<Client<typeof BillingAdminService>, "listPlans" | "listServices" | "listTopUpOffers">;

// The key makes a repeated call safe: it is set once, before the first attempt, and reused by retries.
const idempotency: Interceptor = (next) => (req) => {
  const message = req.message as { idempotencyKey?: unknown };
  if ("idempotencyKey" in message && message.idempotencyKey === "") {
    message.idempotencyKey = uuidv7();
  }
  return next(req);
};

// connect-es wraps errors thrown by interceptors, so the mapping sits on the public methods.
const withBillingErrors = <T extends object>(client: T): T =>
  new Proxy(client, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]) =>
        (value as (...a: unknown[]) => Promise<unknown>).apply(target, args).catch((err: unknown) => {
          throw toBillingError(err);
        });
    },
  });

let browserWarned = false;

export class BillingClient {
  readonly customers: Client<typeof CustomerService>;
  readonly catalog: CatalogClient;

  constructor(options: BillingClientOptions) {
    if (!options.apiKey || !options.secret) {
      throw new TypeError("apiKey and secret are required");
    }
    if (!browserWarned && "window" in globalThis && "document" in globalThis) {
      browserWarned = true;
      console.warn("SMounters Billing: the secret must never reach a browser. Use this SDK on the server only.");
    }
    const baseUrl = (options.baseUrl ?? "https://api.smounters.com").replace(/\/+$/, "");
    const transport = createConnectTransport({
      baseUrl: `${baseUrl}/rpc`,
      useBinaryFormat: false,
      jsonOptions: { ignoreUnknownFields: true },
      defaultTimeoutMs: options.timeout ?? 30_000,
      fetch: createSigningFetch({
        apiKey: options.apiKey,
        secret: options.secret,
        maxRetries: options.maxRetries ?? 3,
        fetch: options.fetch,
        userAgent: `smounters-billing-node/${VERSION}`,
      }),
      interceptors: [idempotency],
    });
    this.customers = withBillingErrors(createClient(CustomerService, transport));
    const admin = withBillingErrors(createClient(BillingAdminService, transport));
    this.catalog = {
      listPlans: admin.listPlans,
      listServices: admin.listServices,
      listTopUpOffers: admin.listTopUpOffers,
    };
  }
}

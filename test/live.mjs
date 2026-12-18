// Live scenario against a real stand (dev by default). Skipped without BILLING_API_KEY.
// Runs on Node, Bun and Deno against the built dist/, with no test framework.
import process from "node:process";
import { BillingClient, BillingError, BillingPaymentPurpose } from "../dist/index.js";

const runtime = globalThis.Deno ? "deno" : globalThis.Bun ? "bun" : "node";
const apiKey = process.env.BILLING_API_KEY ?? "";
const secret = process.env.BILLING_API_SECRET ?? "";
const baseUrl = process.env.BILLING_BASE_URL || undefined;

const ok = (step) => console.log(`live: ${step} ok`);

async function scenario(billing) {
  const suffix = `${runtime}-${Date.now()}`;
  let customerId = "";
  try {
    const created = await billing.customers.createCustomer({
      customer: { externalId: `sdk-ci-${suffix}`, metadata: { values: { name: "SDK CI" } } },
    });
    customerId = created.customer?.id ?? "";
    if (!customerId) {
      throw new Error("createCustomer: no customer id returned");
    }
    ok("createCustomer");

    const payment = {
      customerId,
      purpose: BillingPaymentPurpose.BALANCE,
      amount: { amount: "10", currency: "USD" },
      externalId: `sdk-ci-pay-${suffix}`,
      idempotencyKey: crypto.randomUUID(),
    };
    const first = await billing.customers.recordCustomerPayment(payment);
    const paymentId = first.payment?.id ?? "";
    if (!paymentId) {
      throw new Error("recordCustomerPayment: no payment id returned");
    }
    ok("recordCustomerPayment");

    const repeat = await billing.customers.recordCustomerPayment(payment);
    if (repeat.payment?.id !== paymentId) {
      throw new Error("recordCustomerPayment: repeated call with the same key returned another payment");
    }
    ok("recordCustomerPayment idempotent");

    const balance = await billing.customers.getCustomerBalance({ id: customerId });
    if (Number(balance.balance?.available?.amount) !== 10) {
      throw new Error(`getCustomerBalance: expected available 10, got ${balance.balance?.available?.amount}`);
    }
    ok("getCustomerBalance");

    await billing.customers.chargeUsage({
      customerId,
      cost: { cost: { case: "amount", value: { amount: "1.5", currency: "USD" } } },
      idempotencyKey: crypto.randomUUID(),
      externalRef: "sdk-ci-charge",
    });
    ok("chargeUsage");

    const after = await billing.customers.getCustomerBalance({ id: customerId });
    if (Number(after.balance?.available?.amount) !== 8.5) {
      throw new Error(`balance after chargeUsage: expected 8.5, got ${after.balance?.available?.amount}`);
    }
    ok("balance after chargeUsage");

    const transactions = await billing.customers.listCustomerTransactions({ customerId });
    if (transactions.items.length < 2) {
      throw new Error(`listCustomerTransactions: expected at least 2 items, got ${transactions.items.length}`);
    }
    ok("listCustomerTransactions");

    let thrown = null;
    try {
      await billing.customers.getCustomer({ key: { case: "id", value: crypto.randomUUID() } });
    } catch (err) {
      thrown = err;
    }
    if (!(thrown instanceof BillingError) || thrown.code !== "not_found") {
      throw new Error(`getCustomer unknown id: expected BillingError not_found, got ${thrown?.name} ${thrown?.code}`);
    }
    ok("getCustomer not found");

    await billing.catalog.listPlans({});
    ok("catalog.listPlans");
  } finally {
    if (customerId) {
      try {
        await billing.customers.deleteCustomer({ id: customerId });
      } catch (err) {
        console.log(`live: cleanup failed (customer ${customerId}): ${err.message}`);
      }
    }
  }
}

if (!apiKey) {
  console.log("live: skipped (no BILLING_API_KEY)");
} else {
  try {
    await scenario(new BillingClient({ apiKey, secret, baseUrl }));
    console.log("live: ok");
  } catch (err) {
    console.error(`live: failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

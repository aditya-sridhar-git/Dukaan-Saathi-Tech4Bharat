import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { MemoryStore } from "@/lib/db/memory";
import { creditOutstanding } from "@/lib/guardrails";
import { recordCredit } from "@/lib/ingest";
import { customerKey, findCustomers, khataBalances } from "@/lib/khata";
import { generateSeed } from "@/lib/seed";
import type { CreditEntry } from "@/lib/types";

const NOW = new Date("2026-11-18T06:00:00Z");
const entry = (customer: string, amount: number, ts = "2026-11-10T10:00:00Z"): CreditEntry => ({ id: Math.random().toString(36), shop_id: "s", customer, amount, ts, source: "web" });

async function emptyShopStore() {
  const shopId = "shop-sharma";
  const seed = generateSeed(NOW);
  // A clean ledger for shop-sharma: drop the seeded khata.
  seed.credit = seed.credit.filter((c) => c.shop_id !== shopId);
  const store = new MemoryStore();
  await store.resetDemo(seed);
  return { store, shopId };
}

describe("khata names", () => {
  it("treats case and spacing as the same customer", () => {
    expect(customerKey("  Ramesh   JI ")).toBe("ramesh ji");
    expect(customerKey("RAMESH ji")).toBe(customerKey("ramesh Ji"));
  });

  it("totals balances per customer ignoring case, keeping the first spelling", () => {
    const b = khataBalances([entry("Ramesh", 500, "2026-11-01T10:00:00Z"), entry("ramesh", 200, "2026-11-03T10:00:00Z"), entry("RAMESH ", -300, "2026-11-05T10:00:00Z"), entry("Sunita", 100)]);
    expect(b).toHaveLength(2);
    expect(b[0]).toMatchObject({ customer: "Ramesh", balance: 400, given: 700, repaid: 300, entries: 3, last_ts: "2026-11-05T10:00:00Z" });
    expect(b[1]).toMatchObject({ customer: "Sunita", balance: 100 });
  });

  it("outstanding nets repayments across spellings, and an advance doesn't offset others", () => {
    expect(creditOutstanding([entry("Ramesh", 500), entry("ramesh", -500), entry("Sunita", 100)])).toBe(100);
    expect(creditOutstanding([entry("Ramesh", -200), entry("Sunita", 100)])).toBe(100);
  });

  it("finds customers by exact, partial or first-word names", () => {
    const b = khataBalances([entry("Ramesh Kumar", 100), entry("Rameshwar", 50), entry("Sunita Devi", 30)]);
    expect(findCustomers(b, "ramesh kumar").map((c) => c.customer)).toEqual(["Ramesh Kumar"]);
    expect(findCustomers(b, "ramesh").map((c) => c.customer).sort()).toEqual(["Ramesh Kumar", "Rameshwar"]);
    expect(findCustomers(b, "sun dev").map((c) => c.customer)).toEqual(["Sunita Devi"]);
    expect(findCustomers(b, "")).toEqual([]);
  });
});

describe("recordCredit", () => {
  it("stores new entries under the existing customer's spelling", async () => {
    const { store, shopId } = await emptyShopStore();
    await recordCredit(store, shopId, [{ customer: "Ramesh Kumar", amount: 300, kind: "given" }], "web", NOW);
    await recordCredit(store, shopId, [{ customer: "  ramesh   KUMAR ", amount: 100, kind: "repaid" }], "web", NOW);
    const rows = await store.listCredit(shopId);
    expect(rows.map((r) => r.customer)).toEqual(["Ramesh Kumar", "Ramesh Kumar"]);
    expect(khataBalances(rows)[0]).toMatchObject({ customer: "Ramesh Kumar", balance: 200 });
  });

  it("merges different spellings inside one batch and skips empty or zero rows", async () => {
    const { store, shopId } = await emptyShopStore();
    const n = await recordCredit(
      store,
      shopId,
      [
        { customer: "Sunita", amount: 50, kind: "given" },
        { customer: "SUNITA", amount: 20, kind: "given" },
        { customer: "   ", amount: 20, kind: "given" },
        { customer: "Raju", amount: 0, kind: "given" },
        { customer: "Raju", amount: 0.3, kind: "given" },
      ],
      "web",
      NOW,
    );
    expect(n).toBe(2);
    expect((await store.listCredit(shopId)).map((r) => r.customer)).toEqual(["Sunita", "Sunita"]);
  });
});

describe("get_khata tool", () => {
  it("answers per customer and for the whole book, even for read-only senders", async () => {
    const { runTool } = await import("@/lib/agent/tools");
    const { store, shopId } = await emptyShopStore();
    await recordCredit(store, shopId, [{ customer: "Ramesh Kumar", amount: 400, kind: "given" }, { customer: "Sunita", amount: 150, kind: "given" }, { customer: "Sunita", amount: 150, kind: "repaid" }], "web", NOW);
    const ctx = { store, shopId, now: NOW, channel: "web" as const, createdOrderIds: [], readOnly: true };

    const one = (await runTool("get_khata", { customer: "ramesh" }, ctx)) as { found: boolean; customer: string; owes: number; recent_entries: unknown[] };
    expect(one).toMatchObject({ found: true, customer: "Ramesh Kumar", owes: 400 });
    expect(one.recent_entries).toHaveLength(1);

    const all = (await runTool("get_khata", {}, ctx)) as { total_outstanding: number; customers_owing: number; customers: { customer: string }[] };
    expect(all.total_outstanding).toBe(400);
    expect(all.customers.map((c) => c.customer)).toEqual(["Ramesh Kumar"]);

    const settled = (await runTool("get_khata", { include_settled: true }, ctx)) as { customers: { customer: string }[] };
    expect(settled.customers).toHaveLength(2);

    const none = (await runTool("get_khata", { customer: "Mohan" }, ctx)) as { found: boolean };
    expect(none.found).toBe(false);
  });

  it("record_credit reports the customer's new balance", async () => {
    const { runTool } = await import("@/lib/agent/tools");
    const { store, shopId } = await emptyShopStore();
    const ctx = { store, shopId, now: NOW, channel: "web" as const, createdOrderIds: [] };
    await runTool("record_credit", { entries: [{ customer: "Ramesh", amount: 500, kind: "given" }] }, ctx);
    const r = (await runTool("record_credit", { entries: [{ customer: "RAMESH", amount: 200, kind: "repaid" }] }, ctx)) as { customer_balances_now: { customer: string; owes: number }[] };
    expect(r.customer_balances_now).toEqual([{ customer: "Ramesh", owes: 300 }]);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

// /api/khata is thin: session check, zod body, recordCredit. Only the session lookup is replaced.
vi.mock("server-only", () => ({}));
const who: { shopId: string | null } = { shopId: null };
vi.mock("@/lib/session", () => ({
  shopOr401: async () => {
    const shop = who.shopId ? await getStore().getShop(who.shopId) : null;
    return shop ? { shop } : { error: Response.json({ error: "Please log in" }, { status: 401 }) };
  },
}));

import { GET, POST } from "@/app/api/khata/route";
import { getStore } from "@/lib/db";
import { MemoryStore } from "@/lib/db/memory";
import { budgetView, creditOutstanding } from "@/lib/guardrails";
import { recordCredit } from "@/lib/ingest";
import { canonicalCustomer, cleanCustomerName, findCustomers, khataBalances, knownCustomers } from "@/lib/khata";
import { generateSeed } from "@/lib/seed";
import type { CreditEntry } from "@/lib/types";
import { istDate } from "@/lib/util";

const NOW = new Date("2026-11-18T06:00:00Z");
const SHOP = "shop-sharma";
const post = (body: unknown) => new Request("http://x/api/khata", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const entry = (customer: string, amount: number, ts = "2026-11-10T10:00:00Z"): CreditEntry => ({ id: Math.random().toString(36), shop_id: SHOP, customer, amount, ts, source: "web" });
type Cust = { customer: string; balance: number };

let store: MemoryStore;
beforeEach(async () => {
  const seed = generateSeed(NOW);
  seed.credit = seed.credit.filter((c) => c.shop_id !== SHOP);
  store = new MemoryStore();
  await store.resetDemo(seed);
  (globalThis as { __dukaanStore?: unknown }).__dukaanStore = store;
  expect(getStore()).toBe(store);
  who.shopId = SHOP;
});

describe("khata helpers", () => {
  it("cleans names and caps them at 60 characters", () => {
    expect(cleanCustomerName("  Ramesh \t  Kumar ")).toBe("Ramesh Kumar");
    expect(cleanCustomerName("x".repeat(80))).toHaveLength(60);
  });

  it("knownCustomers keeps the earliest spelling, and canonicalCustomer reuses it", () => {
    const known = knownCustomers([entry("RAMESH", 10, "2026-11-05T00:00:00Z"), entry("Ramesh", 10, "2026-11-01T00:00:00Z")]);
    expect(known.get("ramesh")).toBe("Ramesh");
    expect(canonicalCustomer(" ramesh ", known)).toBe("Ramesh");
    expect(canonicalCustomer("Sunita  Devi", known)).toBe("Sunita Devi");
  });

  it("shows an advance as a negative balance, sorted after people who owe", () => {
    const b = khataBalances([entry("Mohan", -200), entry("Sunita", 100), entry("Raju", 50), entry("Raju", -50)]);
    expect(b.map((c) => [c.customer, c.balance])).toEqual([["Sunita", 100], ["Raju", 0], ["Mohan", -200]]);
    expect(creditOutstanding(b.map((c) => entry(c.customer, c.balance)))).toBe(100);
  });

  it("ignores blank names and prefers an exact match over partials", () => {
    expect(khataBalances([entry("   ", 100)])).toEqual([]);
    const b = khataBalances([entry("Ramesh", 10), entry("Ramesh Kumar", 20)]);
    expect(findCustomers(b, "RAMESH").map((c) => c.customer)).toEqual(["Ramesh"]);
    expect(findCustomers(b, "kumar").map((c) => c.customer)).toEqual(["Ramesh Kumar"]);
    expect(findCustomers(b, "mohan")).toEqual([]);
  });
});

describe("recordCredit dates and budget", () => {
  it("uses the given IST date and falls back to now for a bad one", async () => {
    await recordCredit(store, SHOP, [{ customer: "A", amount: 10, kind: "given", date: "2026-11-02" }, { customer: "B", amount: 10, kind: "given", date: "2/11/26" }], "web", NOW);
    const rows = await store.listCredit(SHOP);
    expect(rows.find((r) => r.customer === "A")!.ts).toBe("2026-11-02T06:30:00.000Z");
    expect(rows.find((r) => r.customer === "B")!.ts).toBe(NOW.toISOString());
  });

  it("rounds amounts and stores repayments as negative", async () => {
    await recordCredit(store, SHOP, [{ customer: "A", amount: 99.6, kind: "given" }, { customer: "a", amount: 40, kind: "repaid" }], "web", NOW);
    expect((await store.listCredit(SHOP)).map((r) => r.amount)).toEqual([100, -40]);
  });

  it("udhaar raises the budget reserve, and repayment releases it", async () => {
    const shop = (await store.getShop(SHOP))!;
    const reserve = async () => budgetView(shop, await store.listCredit(SHOP), await store.listOrders(SHOP)).credit_reserve;
    const before = await reserve();
    await recordCredit(store, SHOP, [{ customer: "Ramesh", amount: 1000, kind: "given" }], "web", NOW);
    expect(await reserve()).toBeGreaterThan(before);
    await recordCredit(store, SHOP, [{ customer: "ramesh", amount: 1000, kind: "repaid" }], "web", NOW);
    expect(await reserve()).toBe(before);
  });
});

describe("/api/khata", () => {
  it("refuses anyone who isn't logged in", async () => {
    who.shopId = null;
    expect((await GET()).status).toBe(401);
    expect((await POST(post({ customer: "A", amount: 10, kind: "given" }))).status).toBe(401);
    expect(await store.listCredit(SHOP)).toEqual([]);
  });

  it("saves an entry and returns balances and the budget effect", async () => {
    const r = await POST(post({ customer: "Ramesh", amount: 500, kind: "given" }));
    expect(r.status).toBe(200);
    const body = (await r.json()) as { ok: boolean; recorded: number; customers: Cust[]; credit_outstanding: number; credit_reserve: number };
    expect(body).toMatchObject({ ok: true, recorded: 1, credit_outstanding: 500 });
    expect(body.credit_reserve).toBeGreaterThan(0);
    expect(body.customers).toMatchObject([{ customer: "Ramesh", balance: 500 }]);

    await POST(post({ customer: "  RAMESH ", amount: 200, kind: "repaid" }));
    const list = (await (await GET()).json()) as { customers: Cust[] };
    expect(list.customers).toMatchObject([{ customer: "Ramesh", balance: 300 }]);
  });

  it("rejects bad bodies with a 400 and saves nothing", async () => {
    for (const bad of [
      { customer: "", amount: 10, kind: "given" },
      { customer: "A", amount: 0, kind: "given" },
      { customer: "A", amount: -5, kind: "given" },
      { customer: "A", amount: 2_000_000, kind: "given" },
      { customer: "A", amount: "10", kind: "given" },
      { customer: "A", amount: 10, kind: "gift" },
      { customer: "A", amount: 10, kind: "given", date: "18-11-2026" },
    ]) {
      expect((await POST(post(bad))).status, JSON.stringify(bad)).toBe(400);
    }
    expect(await store.listCredit(SHOP)).toEqual([]);
  });

  it("keeps a past date and turns a future date into today", async () => {
    await POST(post({ customer: "Old", amount: 10, kind: "given", date: "2026-01-05" }));
    await POST(post({ customer: "Future", amount: 10, kind: "given", date: "2999-01-01" }));
    const rows = await store.listCredit(SHOP);
    expect(istDate(rows.find((r) => r.customer === "Old")!.ts)).toBe("2026-01-05");
    expect(istDate(rows.find((r) => r.customer === "Future")!.ts)).toBe(istDate());
  });

  it("only touches the logged-in shop's khata", async () => {
    const other = (await store.listCredit("shop-lakshmi")).length;
    await POST(post({ customer: "Ramesh", amount: 50, kind: "given" }));
    expect((await store.listCredit("shop-lakshmi")).length).toBe(other);
  });
});

describe("get_khata tool, ambiguous names", () => {
  it("asks which customer when several match", async () => {
    const { runTool } = await import("@/lib/agent/tools");
    await recordCredit(store, SHOP, [{ customer: "Ramesh Kumar", amount: 100, kind: "given" }, { customer: "Rameshwar", amount: 50, kind: "given" }], "web", NOW);
    const ctx = { store, shopId: SHOP, now: NOW, channel: "web" as const, createdOrderIds: [], readOnly: true };
    const r = (await runTool("get_khata", { customer: "ramesh" }, ctx)) as { found: boolean; candidates: { customer: string }[] };
    expect(r.found).toBe(false);
    expect(r.candidates.map((c) => c.customer).sort()).toEqual(["Ramesh Kumar", "Rameshwar"]);
  });
});

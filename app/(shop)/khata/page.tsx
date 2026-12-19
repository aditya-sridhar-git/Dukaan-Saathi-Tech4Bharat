import { KhataBook, type KhataRow } from "@/components/khata-book";
import { getStore } from "@/lib/db";
import { budgetView } from "@/lib/guardrails";
import { khataBalances, customerKey } from "@/lib/khata";
import { requireShop } from "@/lib/session";

export default async function KhataPage() {
  const shop = await requireShop();
  const store = getStore();
  const [credit, orders] = await Promise.all([store.listCredit(shop.id), store.listOrders(shop.id)]);
  const budget = budgetView(shop, credit, orders);
  const customers = khataBalances(credit);
  // Newest first; the history under each customer is cut client-side.
  const entries: KhataRow[] = [...credit]
    .sort((a, b) => b.ts.localeCompare(a.ts))
    .slice(0, 1500)
    .map((e) => ({ id: e.id, key: customerKey(e.customer), amount: e.amount, ts: e.ts, source: e.source }));
  return <KhataBook customers={customers} entries={entries} outstanding={budget.credit_outstanding} reserve={budget.credit_reserve} lang={shop.language} />;
}

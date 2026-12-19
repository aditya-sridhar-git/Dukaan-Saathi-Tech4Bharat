import { z } from "zod";
import { getStore } from "@/lib/db";
import { budgetView } from "@/lib/guardrails";
import { errorResponse } from "@/lib/http";
import { recordCredit } from "@/lib/ingest";
import { khataBalances } from "@/lib/khata";
import { shopOr401 } from "@/lib/session";
import { istDate } from "@/lib/util";

const Body = z.object({
  customer: z.string().trim().min(1).max(60),
  amount: z.number().positive().max(1_000_000),
  kind: z.enum(["given", "repaid"]),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

/** Every customer's balance plus the latest entries. */
export async function GET() {
  const s = await shopOr401();
  if ("error" in s) return s.error;
  try {
    const credit = await getStore().listCredit(s.shop.id);
    return Response.json({ customers: khataBalances(credit) });
  } catch (e) {
    return errorResponse(e);
  }
}

/** One entry typed in by the owner: credit given to a customer, or money they paid back. */
export async function POST(req: Request) {
  const s = await shopOr401();
  if ("error" in s) return s.error;
  try {
    const body = Body.parse(await req.json());
    // A future date would sit oddly in the history; treat it as today.
    const date = body.date && body.date <= istDate() ? body.date : null;
    const store = getStore();
    const n = await recordCredit(store, s.shop.id, [{ ...body, date }], "web");
    const [credit, orders] = await Promise.all([store.listCredit(s.shop.id), store.listOrders(s.shop.id)]);
    const budget = budgetView(s.shop, credit, orders);
    return Response.json({ ok: true, recorded: n, customers: khataBalances(credit), credit_outstanding: budget.credit_outstanding, credit_reserve: budget.credit_reserve });
  } catch (e) {
    return errorResponse(e);
  }
}

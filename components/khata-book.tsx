"use client";

import { ArrowDownLeft, ArrowUpRight, Camera, CheckCircle2, ChevronDown, Loader2, Search, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState } from "react";
import { t, tn, type Key } from "@/lib/i18n";
import { customerKey, type KhataCustomer } from "@/lib/khata";
import type { CreditEntry, Lang } from "@/lib/types";
import { cn, inr, istDate } from "@/lib/util";
import { api } from "./actions";
import { Card, Empty, SectionTitle, btn, input } from "./ui";

export interface KhataRow {
  id: string;
  key: string;
  amount: number;
  ts: string;
  source: CreditEntry["source"];
}

type Kind = "given" | "repaid";

const MAX_SUGGESTIONS = 8;

function balanceLabel(c: Pick<KhataCustomer, "balance">, L: Lang): string {
  if (c.balance > 0) return t("kh_owes", L, { x: inr(c.balance) });
  if (c.balance < 0) return t("kh_advance", L, { x: inr(-c.balance) });
  return t("kh_settled", L);
}

function shortDate(iso: string, L: Lang): string {
  return new Date(iso).toLocaleDateString(L === "hi" ? "hi-IN" : "en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
}

/** Names that start with what was typed come first, then names that contain it anywhere. */
function suggest(customers: KhataCustomer[], typed: string): KhataCustomer[] {
  const q = customerKey(typed);
  if (!q) return [...customers].sort((a, b) => b.last_ts.localeCompare(a.last_ts)).slice(0, MAX_SUGGESTIONS);
  const starts: KhataCustomer[] = [];
  const word: KhataCustomer[] = [];
  const contains: KhataCustomer[] = [];
  for (const c of customers) {
    if (c.key.startsWith(q)) starts.push(c);
    else if (c.key.split(" ").some((w) => w.startsWith(q))) word.push(c);
    else if (c.key.includes(q)) contains.push(c);
  }
  return [...starts, ...word, ...contains].slice(0, MAX_SUGGESTIONS);
}

export function KhataBook({
  customers,
  entries,
  outstanding,
  reserve,
  lang: L,
}: {
  customers: KhataCustomer[];
  entries: KhataRow[];
  outstanding: number;
  reserve: number;
  lang: Lang;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const today = istDate();

  // Form
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<Kind>("given");
  const [date, setDate] = useState(today);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  // List
  const [query, setQuery] = useState("");
  const [owingOnly, setOwingOnly] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);

  const byKey = useMemo(() => new Map(customers.map((c) => [c.key, c])), [customers]);
  const historyOf = useMemo(() => {
    const m = new Map<string, KhataRow[]>();
    for (const e of entries) {
      const list = m.get(e.key);
      if (list) list.push(e);
      else m.set(e.key, [e]);
    }
    return m;
  }, [entries]);

  const match = byKey.get(customerKey(name)) ?? null;
  const suggestions = useMemo(() => suggest(customers, name), [customers, name]);
  const owing = customers.filter((c) => c.balance > 0);
  const amt = Number(amount) || 0;
  const overpay = kind === "repaid" && match && amt > Math.max(0, match.balance) ? Math.max(0, match.balance) : null;
  const canSave = customerKey(name).length > 0 && amt > 0 && !busy;

  const shown = useMemo(() => {
    const q = customerKey(query);
    return customers.filter((c) => (!owingOnly || c.balance > 0) && (!q || c.key.includes(q)));
  }, [customers, owingOnly, query]);

  function pick(c: KhataCustomer) {
    setName(c.customer);
    setOpen(false);
    setActive(-1);
    amountRef.current?.focus();
  }

  function startEntry(c: KhataCustomer, k: Kind) {
    setName(c.customer);
    setKind(k);
    setAmount(k === "repaid" && c.balance > 0 ? String(c.balance) : "");
    setSaved(null);
    setError(null);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    // After the scroll starts, so the keyboard doesn't fight it on phones.
    setTimeout(() => amountRef.current?.focus({ preventScroll: true }), 250);
  }

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const r = await api<{ customers: KhataCustomer[] }>("/api/khata", {
        body: { customer: name.trim(), amount: amt, kind, date: date && date !== today ? date : null },
      });
      const after = r.customers.find((c) => c.key === customerKey(name));
      const who = after?.customer ?? name.trim();
      const bal = after?.balance ?? 0;
      setSaved(
        bal > 0 ? t("kh_savedOwes", L, { c: who, x: inr(bal) }) : bal < 0 ? t("kh_savedAdvance", L, { c: who, x: inr(-bal) }) : t("kh_savedClear", L, { c: who }),
      );
      setName("");
      setAmount("");
      setDate(today);
      router.refresh();
      nameRef.current?.focus();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function onNameKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(suggestions.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(-1, i - 1));
    } else if (e.key === "Enter") {
      if (open && active >= 0 && suggestions[active]) {
        e.preventDefault();
        pick(suggestions[active]);
      } else {
        setOpen(false);
        amountRef.current?.focus();
        e.preventDefault();
      }
    } else if (e.key === "Escape") {
      setOpen(false);
      setActive(-1);
    }
  }

  const showList = open && suggestions.length > 0 && !(suggestions.length === 1 && suggestions[0].key === customerKey(name));

  return (
    <div className="space-y-4">
      <div className="rise flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("kh_title", L)}</h1>
          <p className="text-sm text-ink-3">{t("kh_sub", L)}</p>
        </div>
        <Link href="/scan" className={btn.ghost + " shrink-0 text-xs"}>
          <Camera className="h-4 w-4" />
          {t("kh_scan", L)}
        </Link>
      </div>

      {/* Total due */}
      <section className="rise khata overflow-hidden rounded-md p-5" style={{ ["--d" as string]: "40ms" }}>
        <div className="mono text-[11px] font-bold text-brand">{t("kh_outstanding", L)}</div>
        <div className="tabular mt-2 font-display text-[2.8rem] font-black leading-none tracking-[-0.04em]">{inr(outstanding)}</div>
        <p className="mt-2 text-sm text-ink-2">{tn(owing.length, "kh_owingOne", "kh_owingCount", L)}</p>
        {reserve > 0 && <p className="mt-1 text-xs text-ink-3">{t("kh_reserveNote", L, { x: inr(reserve) })}</p>}
      </section>

      {/* Manual entry */}
      <div ref={formRef} className="scroll-mt-20">
        <Card delay={60}>
          <SectionTitle icon={UserPlus}>{t("kh_add", L)}</SectionTitle>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label={t("kh_add", L)}>
              {(["given", "repaid"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={kind === k}
                  onClick={() => setKind(k)}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-md border-2 px-3 py-2.5 text-sm font-bold transition-[background-color,color,transform] active:translate-x-[2px] active:translate-y-[2px]",
                    kind === k ? (k === "given" ? "border-ink bg-warning-soft text-warning-text shadow-[3px_3px_0_0_var(--ink)]" : "border-ink bg-good-soft text-good-text shadow-[3px_3px_0_0_var(--ink)]") : "border-line text-ink-3 hover:border-ink",
                  )}
                >
                  {k === "given" ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownLeft className="h-4 w-4" />}
                  {t(k === "given" ? "kh_given" : "kh_repaid", L)}
                </button>
              ))}
            </div>

            <div className="relative">
              <label htmlFor={`${listId}-name`} className="mono text-[11px] font-bold text-ink-2">
                {t("kh_customer", L)}
              </label>
              <input
                id={`${listId}-name`}
                ref={nameRef}
                role="combobox"
                aria-expanded={showList}
                aria-controls={`${listId}-list`}
                aria-autocomplete="list"
                aria-activedescendant={showList && active >= 0 ? `${listId}-opt-${active}` : undefined}
                autoComplete="off"
                autoCapitalize="words"
                enterKeyHint="next"
                maxLength={60}
                placeholder={t("kh_customerPh", L)}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setOpen(true);
                  setActive(-1);
                  setSaved(null);
                }}
                onFocus={() => setOpen(true)}
                onBlur={() => setOpen(false)}
                onKeyDown={onNameKey}
                className={input + " mt-1"}
              />
              {showList && (
                <ul id={`${listId}-list`} role="listbox" className="paper absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-md py-1">
                  {suggestions.map((c, i) => (
                    <li
                      key={c.key}
                      id={`${listId}-opt-${i}`}
                      role="option"
                      aria-selected={i === active}
                      // mousedown, not click: fires before the input's blur closes the list.
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pick(c);
                      }}
                      onMouseEnter={() => setActive(i)}
                      className={cn("flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5", i === active && "bg-brand-soft")}
                    >
                      <span className="min-w-0 truncate font-medium">{c.customer}</span>
                      <span className={cn("tabular shrink-0 text-xs", c.balance > 0 ? "text-warning-text" : "text-ink-3")}>{balanceLabel(c, L)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {customerKey(name) && (
                <p className="mt-1.5 text-xs text-ink-3" aria-live="polite">
                  {match ? t("kh_existing", L, { x: `${match.customer} · ${balanceLabel(match, L)}` }) : t("kh_new", L)}
                </p>
              )}
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,10rem)] gap-2">
              <label className="min-w-0">
                <span className="mono text-[11px] font-bold text-ink-2">{t("kh_amount", L)}</span>
                <input
                  ref={amountRef}
                  inputMode="numeric"
                  enterKeyHint="done"
                  placeholder="0"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value.replace(/\D/g, "").slice(0, 7));
                    setSaved(null);
                  }}
                  className={input + " tabular mt-1 text-lg font-semibold"}
                />
              </label>
              <label className="min-w-0">
                <span className="mono text-[11px] font-bold text-ink-2">{t("kh_date", L)}</span>
                <input type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} className={input + " mt-1 px-2.5"} />
              </label>
            </div>

            {overpay !== null && <p className="text-xs text-warning-text">{t("kh_overpay", L, { x: inr(overpay) })}</p>}

            <button type="submit" disabled={!canSave} className={btn.primary + " w-full"}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("kh_save", L)}
            </button>
            {error && (
              <p role="alert" className="text-sm text-critical">
                {error}
              </p>
            )}
            {saved && (
              <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-good-text">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {saved}
              </p>
            )}
          </form>
        </Card>
      </div>

      {/* Customers */}
      <Card delay={100}>
        <SectionTitle
          right={
            customers.length > 0 && (
              <div className="grid grid-cols-2 gap-0.5 rounded-md border-2 border-ink p-0.5 text-[11px] font-bold">
                {([true, false] as const).map((v) => (
                  <button
                    key={String(v)}
                    type="button"
                    aria-pressed={owingOnly === v}
                    onClick={() => setOwingOnly(v)}
                    className={cn("rounded-[3px] px-2 py-1 transition-colors", owingOnly === v ? "bg-ink text-white" : "text-ink-2 hover:bg-brand-soft")}
                  >
                    {t(v ? "kh_showOwing" : "kh_showAll", L)}
                  </button>
                ))}
              </div>
            )
          }
        >
          {t("kh_customers", L)}
        </SectionTitle>

        {customers.length === 0 ? (
          <Empty>{t("kh_none", L)}</Empty>
        ) : (
          <>
            {customers.length > 6 && (
              <label className="relative mb-3 block">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("kh_search", L)} aria-label={t("kh_search", L)} className={input + " py-2.5 pl-9 text-sm"} />
              </label>
            )}
            {shown.length === 0 ? (
              <Empty>{query ? t("kh_noMatch", L) : t("kh_allClear", L)}</Empty>
            ) : (
              <ul className="-mx-4 divide-y divide-line border-t border-line">
                {shown.map((c) => {
                  const isOpen = expanded === c.key;
                  const hist = historyOf.get(c.key) ?? [];
                  return (
                    <li key={c.key}>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setExpanded(isOpen ? null : c.key)}
                        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2"
                      >
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md border-2 border-ink bg-surface font-bold uppercase">{c.customer.slice(0, 1)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{c.customer}</span>
                          <span className="block truncate text-xs text-ink-3">{t("kh_last", L, { d: shortDate(c.last_ts, L) })}</span>
                        </span>
                        <span className={cn("tabular shrink-0 text-right font-semibold", c.balance > 0 ? "text-warning-text" : c.balance < 0 ? "text-good-text" : "text-ink-3")}>
                          {c.balance === 0 ? t("kh_settled", L) : inr(Math.abs(c.balance))}
                          {c.balance < 0 && <span className="block text-[10px] font-medium">{t("kh_advanceShort", L)}</span>}
                        </span>
                        <ChevronDown className={cn("h-4 w-4 shrink-0 text-ink-3 transition-transform duration-200", isOpen && "rotate-180")} />
                      </button>
                      {isOpen && (
                        <div className="bg-surface-2 px-4 pb-4 pt-1">
                          <div className="grid grid-cols-2 gap-2">
                            <button type="button" onClick={() => startEntry(c, "given")} className={btn.secondary + " py-2.5"}>
                              <ArrowUpRight className="h-4 w-4" />
                              {t("kh_addUdhaar", L)}
                            </button>
                            <button type="button" onClick={() => startEntry(c, "repaid")} className={btn.secondary + " py-2.5"}>
                              <ArrowDownLeft className="h-4 w-4" />
                              {t("kh_gotPayment", L)}
                            </button>
                          </div>
                          <p className="tabular mt-3 text-xs text-ink-3">{t("kh_totals", L, { g: inr(c.given), r: inr(c.repaid) })}</p>
                          <h3 className="mono mt-3 text-[11px] font-bold text-ink-2">{t("kh_history", L)}</h3>
                          <ul className="mt-1.5 space-y-1">
                            {hist.slice(0, 20).map((e) => (
                              <li key={e.id} className="flex items-center gap-2 text-sm">
                                {e.amount >= 0 ? <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-warning-text" /> : <ArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-good-text" />}
                                <span className="min-w-0 flex-1 truncate">
                                  {t(e.amount >= 0 ? "kh_given" : "kh_repaid", L)}
                                  <span className="text-xs text-ink-3">
                                    {" · "}
                                    {shortDate(e.ts, L)} · {t(`kh_src_${e.source}` as Key, L)}
                                  </span>
                                </span>
                                <span className={cn("tabular shrink-0 font-medium", e.amount >= 0 ? "text-warning-text" : "text-good-text")}>
                                  {e.amount >= 0 ? "+" : "−"}
                                  {inr(Math.abs(e.amount))}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

// Automatic totals for one item (a صنف) and for a whole page. Shared by browser and server.
// Money is rounded to 2 decimals at every sum so floating-point noise never shows.
export const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

export const CURRENCIES = {
  SAR: { label: 'ريال سعودي', sym: 'ر.س' },
  USD: { label: 'دولار أمريكي', sym: '$' },
  GBP: { label: 'جنيه إسترليني', sym: '£' },
  EGP: { label: 'جنيه مصري', sym: 'ج.م' },
  COIN: { label: 'كوين (بدون عملة)', sym: 'كوين' },
};

export function lineValue(e) {
  if (e.kind === 'buy' || e.kind === 'sale') return r2((Number(e.qty) || 0) * (Number(e.price) || 0));
  if (e.kind === 'pay' || e.kind === 'expense') return r2(Number(e.amount) || 0);
  return 0;
}

/**
 * capital      رأس المال       = Σ buy qty×price
 * expenses     المصاريف        = Σ expense
 * spent        المنصرف         = capital + expenses
 * soldValue    قيمة المبيعات   = Σ sale qty×price
 * paid         المدفوع         = Σ pay
 * due          المفروض يندفع    = soldValue − paid
 * avgBuy       متوسط الشراء     = capital ÷ bought qty
 * avgSell      متوسط البيع      = soldValue ÷ sold qty
 * cogs         تكلفة المباع     = avgBuy × sold qty
 * profit       الربح/الخسارة    = soldValue − cogs − expenses   (green ≥ 0, red < 0)
 * cash         الصافي النقدي    = paid − spent                  (what is in hand right now)
 * stockValue   قيمة الباقي      = remaining qty × avgBuy
 * split        القسمة ٪         = the partner's / seller's share of the profit
 * grossProfit  الربح قبل القسمة
 * partnerShare نصيب القسمة      = grossProfit × split ÷ 100
 * profit       صافي الربح       = grossProfit − partnerShare
 */
export function itemTotals(entries, { split = 0 } = {}) {
  const t = { boughtQty: 0, capital: 0, expenses: 0, soldQty: 0, soldValue: 0, paid: 0 };
  const people = new Map();
  const person = (name) => {
    const key = (name || '').trim() || '—';
    if (!people.has(key)) people.set(key, { name: key, qty: 0, value: 0, paid: 0 });
    return people.get(key);
  };
  for (const e of entries) {
    if (e.deleted) continue;
    const v = lineValue(e);
    if (e.kind === 'buy') { t.boughtQty += Number(e.qty) || 0; t.capital += v; }
    else if (e.kind === 'expense') t.expenses += v;
    else if (e.kind === 'sale') { t.soldQty += Number(e.qty) || 0; t.soldValue += v; const p = person(e.person); p.qty += Number(e.qty) || 0; p.value += v; }
    else if (e.kind === 'pay') { t.paid += v; person(e.person).paid += v; }
  }
  const avgBuy = t.boughtQty ? t.capital / t.boughtQty : 0;
  const avgSell = t.soldQty ? t.soldValue / t.soldQty : 0;
  const cogs = avgBuy * t.soldQty;
  const remainingQty = t.boughtQty - t.soldQty;
  const pct = clampPct(split);
  const gross = r2(t.soldValue - cogs - t.expenses);
  const partnerShare = r2(gross * pct / 100);
  return {
    boughtQty: r3(t.boughtQty), soldQty: r3(t.soldQty), remainingQty: r3(remainingQty),
    capital: r2(t.capital), expenses: r2(t.expenses), spent: r2(t.capital + t.expenses),
    soldValue: r2(t.soldValue), paid: r2(t.paid), due: r2(t.soldValue - t.paid),
    avgBuy: r2(avgBuy), avgSell: r2(avgSell), cogs: r2(cogs),
    split: pct, grossProfit: gross, partnerShare, profit: r2(gross - partnerShare), cash: r2(t.paid - t.capital - t.expenses),
    stockValue: r2(Math.max(remainingQty, 0) * avgBuy),
    people: [...people.values()].map((p) => ({ ...p, qty: r3(p.qty), value: r2(p.value), paid: r2(p.paid), balance: r2(p.value - p.paid) }))
      .sort((a, b) => b.balance - a.balance),
  };
}

const clampPct = (n) => Math.min(Math.max(Number(n) || 0, 0), 100);

/**
 * «حساب المكاسب»: what one deal is expected to earn.
 * buy 100, sell 300, split 50% → gross 200, partner 100, net 100 (100% on the money put in).
 * days (optional): how long the deal takes, to show the profit per day and per month.
 */
export function profitCalc({ buy, sell, qty = 1, split = 0, expenses = 0, days = 0 } = {}) {
  const q = Number(qty) > 0 ? Number(qty) : 1;
  const cost = r2((Number(buy) || 0) * q);
  const revenue = r2((Number(sell) || 0) * q);
  const exp = r2(Number(expenses) || 0);
  const gross = r2(revenue - cost - exp);
  const pct = clampPct(split);
  const partnerShare = r2(gross * pct / 100);
  const net = r2(gross - partnerShare);
  const invested = cost + exp;
  const d = Number(days) > 0 ? Number(days) : 0;
  return {
    qty: q, cost, revenue, expenses: exp, gross, split: pct, partnerShare, net,
    perUnit: r2(net / q),
    roi: invested ? r2((net / invested) * 100) : 0, // كم في المية ربح على الفلوس اللي حطيتها
    margin: revenue ? r2((net / revenue) * 100) : 0,
    days: d, perDay: d ? r2(net / d) : 0, perMonth: d ? r2((net / d) * 30) : 0,
  };
}

/**
 * When an item started and how long it has taken.
 * Finished = everything bought has been sold: the clock stops at the last sale.
 */
export function itemTimeline(createdAt, entries, now = Date.now()) {
  const live = entries.filter((e) => !e.deleted);
  const start = Math.min(createdAt, ...live.map((e) => e.created_at).filter(Boolean));
  let bought = 0, sold = 0, lastSale = 0;
  for (const e of live) {
    if (e.kind === 'buy') bought += Number(e.qty) || 0;
    if (e.kind === 'sale') { sold += Number(e.qty) || 0; lastSale = Math.max(lastSale, e.created_at || 0); }
  }
  const finished = bought > 0 && sold >= bought && lastSale > 0;
  const end = finished ? lastSale : now;
  return { start, end, finished, days: Math.max(0, Math.floor((end - start) / 86_400_000)) };
}

/** «حساب البائع»: owed − (transfers + cash payments) = what is still left for the seller. */
export function ledgerTotals(rows) {
  const t = { owed: 0, transfer: 0, pay: 0 };
  for (const r of rows) if (!r.deleted && t[r.kind] !== undefined) t[r.kind] += Number(r.amount) || 0;
  const sent = t.transfer + t.pay;
  return { owed: r2(t.owed), transfer: r2(t.transfer), pay: r2(t.pay), sent: r2(sent), left: r2(t.owed - sent) };
}

export function pageTotals(itemsTotals) {
  const keys = ['capital', 'expenses', 'spent', 'soldValue', 'paid', 'due', 'grossProfit', 'partnerShare', 'profit', 'cash', 'stockValue'];
  const out = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const t of itemsTotals) for (const k of keys) out[k] += t[k] || 0;
  for (const k of keys) out[k] = r2(out[k]);
  return out;
}

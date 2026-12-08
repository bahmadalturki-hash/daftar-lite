import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEntry, wordsToDigits, normalize } from '../public/js/parse.js';
import { itemTotals, profitCalc, itemTimeline, ledgerTotals } from '../public/js/calc.js';
import { evaluateSheet } from '../public/js/formula.js';

test('arabic sentences become entries', () => {
  assert.deepEqual(parseEntry('محمد أخذ ٥ كراتين بـ ٤٠ ودفع ١٠٠').map((e) => [e.kind, e.person, e.qty, e.price, e.amount]),
    [['sale', 'محمد', 5, 40, null], ['pay', 'محمد', null, null, 100]]);
  assert.deepEqual(parseEntry('اشتريت مية كرتون بثلاثين').map((e) => [e.kind, e.qty, e.price]), [['buy', 100, 30]]);
  assert.deepEqual(parseEntry('مصروف نقل ٢٠٠').map((e) => [e.kind, e.amount, e.note]), [['expense', 200, 'نقل']]);
  assert.equal(parseEntry('خالد دفع خمسه الاف وخمسميه')[0].amount, 5500);
  assert.equal(parseEntry('أبو فهد شال عشرين كرتون', { defaultSell: 35 })[0].price, 35);
  assert.equal(parseEntry('سعد اخذ 3 بـ 50، وفهد دفع 70')[1].person, 'فهد');
  assert.equal(parseEntry('وليد دفع 30')[0].person, 'وليد');
  assert.equal(parseEntry('التمر طيب هالسنة')[0].kind, 'note');
  assert.equal(wordsToDigits(normalize('ثلاث ميه')), '300');
});

test('totals: profit, due, averages', () => {
  const t = itemTotals([
    { kind: 'buy', qty: 100, price: 30 }, { kind: 'expense', amount: 250 },
    { kind: 'sale', person: 'محمد', qty: 20, price: 45 }, { kind: 'pay', person: 'محمد', amount: 600 },
    { kind: 'sale', person: 'سعيد', qty: 10, price: 45 },
  ]);
  assert.equal(t.capital, 3000); assert.equal(t.spent, 3250); assert.equal(t.soldValue, 1350);
  assert.equal(t.paid, 600); assert.equal(t.due, 750); assert.equal(t.remainingQty, 70);
  assert.equal(t.profit, 1350 - 900 - 250);
  assert.equal(t.people.find((p) => p.name === 'محمد').balance, 300);
  assert.ok(itemTotals([{ kind: 'buy', qty: 10, price: 50 }, { kind: 'sale', qty: 10, price: 40 }]).profit < 0);
});

test('split (القسمة), profit calculator, timeline, seller ledger', () => {
  // the owner's example: buy 100, sell 300, split 50% → net profit 100
  const c = profitCalc({ buy: 100, sell: 300, split: 50 });
  assert.equal(c.gross, 200); assert.equal(c.partnerShare, 100); assert.equal(c.net, 100); assert.equal(c.roi, 100);
  const c2 = profitCalc({ buy: 100, sell: 300, qty: 10, split: 50, expenses: 200, days: 10 });
  assert.equal(c2.gross, 1800); assert.equal(c2.net, 900); assert.equal(c2.perDay, 90); assert.equal(c2.perMonth, 2700);
  assert.equal(profitCalc({ buy: 100, sell: 300, split: 250 }).split, 100, 'split is capped at 100%');

  const entries = [{ kind: 'buy', qty: 1, price: 100 }, { kind: 'sale', qty: 1, price: 300 }];
  const t = itemTotals(entries, { split: 50 });
  assert.equal(t.grossProfit, 200); assert.equal(t.partnerShare, 100); assert.equal(t.profit, 100);
  assert.equal(itemTotals(entries).profit, 200, 'no split = the whole profit');

  const D = 86_400_000, t0 = Date.UTC(2026, 0, 1);
  const open = itemTimeline(t0, [{ kind: 'buy', qty: 10, created_at: t0 }, { kind: 'sale', qty: 4, created_at: t0 + 2 * D }], t0 + 5 * D);
  assert.equal(open.finished, false); assert.equal(open.days, 5);
  const done = itemTimeline(t0, [{ kind: 'buy', qty: 10, created_at: t0 }, { kind: 'sale', qty: 10, created_at: t0 + 3 * D }], t0 + 9 * D);
  assert.equal(done.finished, true); assert.equal(done.days, 3);

  const lt = ledgerTotals([{ kind: 'owed', amount: 1000 }, { kind: 'transfer', amount: 600 }, { kind: 'pay', amount: 150 }, { kind: 'pay', amount: 999, deleted: 1 }]);
  assert.deepEqual(lt, { owed: 1000, transfer: 600, pay: 150, sent: 750, left: 250 });
});

test('sheet formulas', () => {
  const v = evaluateSheet({ A1: '10', A2: '٢٠', A3: '=SUM(A1:A2)*2', B1: '=مجموع(A1:A3)', B2: '=B3', B3: '=B2', C1: '=A1/0', D1: '=1+', E1: 'alert(1)' });
  assert.equal(v.A3, 60); assert.equal(v.B1, 90); assert.equal(v.B2, '#دوري'); assert.equal(v.C1, '#خطأ'); assert.equal(v.D1, '#خطأ'); assert.equal(v.E1, 'alert(1)');
});

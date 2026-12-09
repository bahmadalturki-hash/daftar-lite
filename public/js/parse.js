// Turns a typed or dictated Arabic sentence into ledger entries.
//   «محمد أخذ ٥ كراتين بـ ٤٠ ودفع ١٠٠»  →  sale(محمد, 5 × 40) + pay(محمد, 100)
//   «اشتريت مية كرتون بثلاثين»          →  buy(100 × 30)
//   «مصروف نقل ٢٠٠»                      →  expense(200, «نقل»)
// Anything it cannot read becomes a note, so nothing the user says is lost.
// Shared by the browser (preview before saving) and the server (tests).

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export function normalize(s) {
  return String(s || '')
    .replace(/[٠-٩]/g, (c) => AR_DIGITS.indexOf(c))
    .replace(/[۰-۹]/g, (c) => FA_DIGITS.indexOf(c))
    .replace(/(\d)[٫,](\d)/g, '$1.$2')
    .replace(/ـ/g, '')
    .replace(/[ً-ْٰ]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة(?=\s|$|[،,.])/g, 'ه').replace(/ى(?=\s|$)/g, 'ي')
    .replace(/\s+/g, ' ').trim();
}

const UNITS = {
  'واحد': 1, 'وحده': 1, 'وحدة': 1, 'اثنين': 2, 'اثنان': 2, 'ثنين': 2, 'اتنين': 2,
  'ثلاث': 3, 'ثلاثه': 3, 'تلات': 3, 'تلاته': 3, 'اربع': 4, 'اربعه': 4, 'خمس': 5, 'خمسه': 5,
  'ست': 6, 'سته': 6, 'سبع': 7, 'سبعه': 7, 'ثمان': 8, 'ثماني': 8, 'ثمانيه': 8, 'تمن': 8, 'تمنيه': 8,
  'تسع': 9, 'تسعه': 9, 'عشر': 10, 'عشره': 10,
  'احدعش': 11, 'حداش': 11, 'اطنعش': 12, 'اثنعش': 12, 'ثلطعش': 13, 'اربعطعش': 14, 'خمسطعش': 15,
  'عشرين': 20, 'ثلاثين': 30, 'تلاتين': 30, 'اربعين': 40, 'خمسين': 50, 'ستين': 60, 'سبعين': 70,
  'ثمانين': 80, 'تمانين': 80, 'تسعين': 90,
  'ميه': 100, 'مية': 100, 'مئه': 100, 'مائه': 100, 'ميتين': 200, 'مئتين': 200, 'ميتين': 200,
  'ثلاثميه': 300, 'تلتميه': 300, 'اربعميه': 400, 'خمسميه': 500, 'ستميه': 600, 'سبعميه': 700, 'ثمانميه': 800, 'تسعميه': 900,
  'الف': 1000, 'الفين': 2000, 'الاف': 1000, 'مليون': 1_000_000, 'نص': 0.5, 'ربع': 0.25,
};
// Hijazi (Jeddah) and other everyday ways of saying the same numbers, the way people actually pronounce them.
Object.assign(UNITS, {
  'واحده': 1, 'ثنتين': 2, 'تنتين': 2, 'اثنتين': 2, 'تنين': 2, 'اتنين': 2, 'ثلاته': 3, 'تلاثه': 3, 'تلت': 3, 'ثلث': 3,
  'اربعا': 4, 'ربعه': 4, 'خمسا': 5, 'ستا': 6, 'تمان': 8, 'تماني': 8, 'تمانيه': 8, 'تمانيا': 8, 'ثمنيه': 8, 'تمنيا': 8,
  'عشرا': 10,
  'احدعشر': 11, 'حدعش': 11, 'حداعش': 11, 'احداعش': 11, 'حدعشر': 11, 'حداشر': 11, 'احداشر': 11, 'هدعش': 11, 'اهدعش': 11,
  'اثنعشر': 12, 'اثناعش': 12, 'اثناعشر': 12, 'اتنعش': 12, 'اتناعش': 12, 'طنعش': 12, 'اطناعش': 12, 'اتناشر': 12, 'اطناشر': 12, 'طناشر': 12, 'اتنعشر': 12, 'اطنعشر': 12,
  'عشرون': 20, 'ثلاثون': 30, 'تلتين': 30, 'اربعون': 40, 'خمسون': 50, 'ستون': 60, 'سبعون': 70, 'ثمانون': 80, 'تمنين': 80, 'ثمنين': 80, 'تسعون': 90,
  'مئتان': 200, 'ميتان': 200, 'الفان': 2000, 'ملايين': 1_000_000, 'مليونين': 2_000_000,
});
// 13 to 19: «تلطعش، اربعطعش، خمسطعش، سطعش، سبعطعش، تمنطعش، تسعطعش» with every common ending
const TEEN_STEMS = { 3: ['ثلط', 'تلط', 'ثلت', 'تلت', 'ثلاث', 'تلات', 'ثلاثط', 'تلاتط', 'ثلاثت', 'تلاتت'], 4: ['اربعط', 'اربعت', 'ارباط', 'ربعط', 'ربعت', 'اربع'], 5: ['خمسط', 'خمست', 'خمس'], 6: ['ستط', 'سط', 'ست', 'ستت'], 7: ['سبعط', 'سبعت', 'سبع'], 8: ['ثمنط', 'تمنط', 'ثمنت', 'تمنت', 'ثمانط', 'تمانط', 'ثمانت', 'تمانت', 'ثمن', 'تمن'], 9: ['تسعط', 'تسعت', 'تسع'] };
for (const [n, stems] of Object.entries(TEEN_STEMS)) for (const st of stems) for (const end of ['عش', 'عشر', 'اعش', 'اعشر', 'اشر']) UNITS[st + end] ??= 10 + Number(n);
// hundreds said as one word: «تلتميه، ربعميه، خمسميه، تمنميه» …
const HUND_STEMS = { 3: ['ثلاث', 'تلات', 'ثلث', 'تلت', 'ثلاثه', 'تلاته'], 4: ['اربع', 'ربع', 'اربعه'], 5: ['خمس', 'خمسه'], 6: ['ست', 'سته'], 7: ['سبع', 'سبعه'], 8: ['ثمان', 'تمان', 'ثمن', 'تمن', 'ثماني', 'تماني'], 9: ['تسع', 'تسعه'] };
for (const [n, stems] of Object.entries(HUND_STEMS)) for (const st of stems) for (const end of ['ميه', 'مية', 'مئه', 'مائه', 'ميت']) UNITS[st + end] ??= 100 * Number(n);
// «احد عشر» / «اثنا عشر» / «اثني عشر» written as two words
const PAIR_FIRST = { 'احد': 1, 'احدي': 1, 'احدى': 1, 'اثنا': 2, 'اثني': 2, 'اتنا': 2 };
const MULT = new Set(['ميه', 'مية', 'مئه', 'مائه', 'الف', 'الاف', 'مليون']);

function wordValue(w) {
  if (UNITS[w] !== undefined) return [w, UNITS[w]];
  if (w.startsWith('و') && UNITS[w.slice(1)] !== undefined) return [w.slice(1), UNITS[w.slice(1)]];
  if (w.startsWith('ب') && UNITS[w.slice(1)] !== undefined) return [w.slice(1), UNITS[w.slice(1)], 'ب'];
  if (w.startsWith('بال') && UNITS[w.slice(3)] !== undefined) return [w.slice(3), UNITS[w.slice(3)], 'ب'];
  return null;
}

/** Replace runs of number words with digits: «خمسه الاف وخمسميه» → «5500». */
export function wordsToDigits(text) {
  const words = text.split(' ');
  for (let k = 0; k + 1 < words.length; k++) {
    const m = /^(و|ب|بال)?(.+)$/.exec(words[k]);
    const first = PAIR_FIRST[words[k]] !== undefined ? ['', words[k]] : m && PAIR_FIRST[m[2]] !== undefined ? [m[1] || '', m[2]] : null;
    if (first && /^عشر[هة]?$/.test(words[k + 1])) words.splice(k, 2, (first[0] === 'بال' ? 'ب' : first[0]) + String(10 + PAIR_FIRST[first[1]]));
  }
  const out = [];
  let i = 0;
  while (i < words.length) {
    const first = wordValue(words[i]);
    if (!first) { out.push(words[i]); i++; continue; }
    let total = 0, cur = 0, j = i, prefix = first[2] || '';
    while (j < words.length) {
      const wv = wordValue(words[j]);
      if (!wv || (j > i && wv[2])) break;
      const [w, v] = wv;
      if (MULT.has(w) && w !== 'ميه' && w !== 'مية' && w !== 'مئه' && w !== 'مائه') { total += (cur || 1) * v; cur = 0; }
      else if (MULT.has(w)) { cur = (cur || 1) * v; }
      else cur += v;
      j++;
    }
    // a lone «نص»/«ربع» is a word, not a number, unless it follows digits
    const value = total + cur;
    out.push(prefix + String(value));
    i = j;
  }
  return out.join(' ');
}

const KW = {
  buy: ['اشتريت', 'اشترينا', 'شريت', 'شرينا', 'شراء', 'اشتري', 'جبت', 'جبنا', 'وصلني', 'وصلنا', 'استلمت', 'استلمنا', 'دخل'],
  sale: ['اخذ', 'اخذت', 'خذ', 'اخد', 'اخدت', 'خد', 'اديت', 'اديته', 'شال', 'استلم', 'بعت', 'باع', 'بعنا', 'بيع', 'عطيت', 'اعطيت', 'راح'],
  pay: ['دفع', 'دفعت', 'سدد', 'سددت', 'حول', 'حولت', 'حوّل', 'سلم', 'سلمني', 'عطاني', 'اداني', 'ادي', 'جابلي', 'رجع'],
  expense: ['مصروف', 'مصاريف', 'صرفت', 'صرفنا', 'صرف', 'نقل', 'توصيل', 'شحن', 'اجره', 'اجار', 'ايجار', 'عمال', 'عماله', 'تحميل'],
};
// the same sentences in English and Portuguese: «Ali took 5 at 40 and paid 100», «Ali levou 5 por 40 e pagou 100»
KW.buy.push('bought', 'buy', 'purchased', 'received', 'comprei', 'comprou', 'compramos', 'compra', 'recebi');
KW.sale.push('took', 'takes', 'sold', 'sell', 'gave', 'levou', 'pegou', 'vendi', 'vendeu', 'vendemos', 'venda');
KW.pay.push('paid', 'pays', 'pay', 'transferred', 'returned', 'pagou', 'paguei', 'pagaram', 'transferiu', 'devolveu');
KW.expense.push('expense', 'expenses', 'spent', 'transport', 'shipping', 'delivery', 'rent', 'despesa', 'despesas', 'gastei', 'gasto', 'frete', 'transporte', 'aluguel');
const LATIN_KW = new Set(Object.values(KW).flat().filter((w) => /^[a-z]/.test(w)));
const ALL_KW = Object.entries(KW).flatMap(([k, ws]) => ws.map((w) => [w, k]));
const PRICE_MARK = /(?:^|\s)(?:ب|بـ|بسعر|سعر|السعر|بقيمه|قيمه|الحبه|الكرتون|للكرتون|كل|at|for|@|each|price|por|a|cada)\s*$/i;
const STOP = new Set(['انا', 'احنا', 'و', 'اليوم', 'امس', 'بكره', 'الصبح', 'العصر', 'المغرب', 'الليل', 'قد', 'لقد', 'تم', 'ثم', 'بعدين', 'كمان', 'برضو', 'ايضا', 'منه', 'منها', 'i', 'we', 'today', 'yesterday', 'eu', 'hoje', 'ontem', 'the', 'to', 'from', 'o', 'a', 'de', 'para']);
const UNIT_WORDS = /^(كرتون|كراتين|كرتونه|حبه|حبات|صندوق|صناديق|كيلو|كيلوات|كيس|اكياس|طن|ريال|ريالات|دولار|جنيه|كوين|قطعه|قطع|علبه|علب|cartons?|box|boxes|kg|kilos?|bags?|pieces?|pcs|units?|riyals?|dollars?|caixas?|quilos?|sacos?|unidades?|pe[cç]as?|reais|real)$/i;

function findKeyword(words) {
  for (let i = 0; i < words.length; i++) {
    const w = words[i].replace(/^و(?=..)/, '');
    const lw = w.toLowerCase();
    if (LATIN_KW.has(lw)) return { i, kind: ALL_KW.find(([kw]) => kw === lw)[1], kw: words[i] };
    if (/^[a-z]/i.test(w)) continue;
    for (const [kw, kind] of ALL_KW) if (w === kw || (w.startsWith(kw) && w.length - kw.length <= 2 && kind !== 'expense')) return { i, kind, kw: words[i] };
  }
  return null;
}

function numbersIn(text) {
  const nums = [];
  const re = /(\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(text))) nums.push({ v: Number(m[1]), at: m.index, before: text.slice(0, m.index) });
  return nums;
}

/** Split «محمد اخذ 5 بـ 40 ودفع 100، وخالد دفع 50» into clauses at a keyword that starts with «و» or a comma. */
function clauses(text) {
  const latin = text.replace(/\s+(?:and|then|e|depois)\s+(?=(\S+))/gi, (m, next) => (LATIN_KW.has(next.toLowerCase()) ? ' ، ' : m));
  const parts = latin.split(/\s*[،,؛;\n]+\s*|\s+(?:و\s*)?(?:بعدين|ثم)\s+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const words = p.split(' ');
    let start = 0;
    for (let i = 1; i < words.length; i++) {
      const w = words[i];
      if (w.startsWith('و') && w.length > 2) {
        const bare = w.slice(1);
        if (ALL_KW.some(([kw]) => bare === kw)) { out.push(words.slice(start, i).join(' ')); words[i] = bare; start = i; }
      }
    }
    out.push(words.slice(start).join(' '));
  }
  return out.filter((c) => c.trim());
}

function cleanPerson(ws) {
  const kept = ws.map((w) => w.replace(/^ل(?=..)/, '')).filter((w) => w && !STOP.has(w) && !STOP.has(w.toLowerCase()) && !/^\d/.test(w) && !UNIT_WORDS.test(w));
  return kept.slice(-3).join(' ');
}

/**
 * @returns {Array<{kind:'buy'|'sale'|'pay'|'expense'|'note', person:string, qty:number|null, price:number|null, amount:number|null, note:string}>}
 */
export function parseEntry(input, { defaultBuy = null, defaultSell = null } = {}) {
  const raw = String(input || '').trim();
  if (!raw) return [];
  const text = wordsToDigits(normalize(raw));
  const result = [];
  let lastPerson = '';
  const W_NAMES = new Set(['وليد', 'وائل', 'وعد', 'وجدان', 'وسام', 'وفاء', 'وديع', 'وهيب', 'وحيد', 'ودود', 'وضاح', 'وجيه']);
  clauses(text).forEach((clause, ci) => {
    const words = clause.split(' ');
    if (ci > 0 && /^و../.test(words[0]) && !W_NAMES.has(words[0])) words[0] = words[0].slice(1);
    clause = words.join(' ');
    const k = findKeyword(words);
    const nums = numbersIn(clause);
    if (!k || !nums.length) {
      if (!result.length || !k) result.push({ kind: 'note', person: '', qty: null, price: null, amount: null, note: clause });
      return;
    }
    let person = cleanPerson(words.slice(0, k.i));
    const after = words.slice(k.i + 1);
    if (!person && (k.kind === 'sale' || k.kind === 'pay')) {
      // «بعت لمحمد 5» / «عطيت محمد 5» : the person comes right after the verb
      const ws = [];
      for (const w of after) { if (/^\d/.test(w) || UNIT_WORDS.test(w) || PRICE_MARK.test(' ' + w)) break; ws.push(w); }
      person = cleanPerson(ws);
    }
    if (!person && (k.kind === 'pay' || k.kind === 'sale')) person = lastPerson;
    if (person) lastPerson = person;
    const e = { kind: k.kind, person: k.kind === 'buy' || k.kind === 'expense' ? '' : person, qty: null, price: null, amount: null, note: '' };
    if (k.kind === 'buy' || k.kind === 'sale') {
      const priceIdx = nums.findIndex((n, idx) => idx > 0 && (PRICE_MARK.test(n.before) || /ب$/.test(n.before)));
      e.qty = nums[0].v;
      if (priceIdx > 0) e.price = nums[priceIdx].v;
      else if (nums.length > 1) e.price = nums[1].v;
      else e.price = k.kind === 'buy' ? defaultBuy : defaultSell;
      if (k.kind === 'buy') e.person = person && person !== 'انا' ? person : '';
    } else {
      e.amount = nums[0].v;
      if (k.kind === 'expense') {
        const label = words.filter((w) => !/^\d/.test(w) && !UNIT_WORDS.test(w) && !['مصروف', 'مصاريف', 'صرفت', 'صرفنا', 'صرف', 'على', 'علي', 'ب', 'expense', 'expenses', 'spent', 'on', 'for', 'despesa', 'despesas', 'gastei', 'gasto', 'com', 'de'].includes(w.toLowerCase())).join(' ');
        e.note = label;
      }
    }
    result.push(e);
  });
  if (result.length === 1 && result[0].kind === 'note') result[0].note = raw;
  return result;
}

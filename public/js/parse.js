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
  sale: ['اخذ', 'اخذت', 'خذ', 'شال', 'استلم', 'بعت', 'باع', 'بعنا', 'بيع', 'عطيت', 'اعطيت', 'راح'],
  pay: ['دفع', 'دفعت', 'سدد', 'سددت', 'حول', 'حولت', 'حوّل', 'سلم', 'سلمني', 'عطاني', 'رجع'],
  expense: ['مصروف', 'مصاريف', 'صرفت', 'صرفنا', 'صرف', 'نقل', 'توصيل', 'شحن', 'اجره', 'اجار', 'ايجار', 'عمال', 'عماله', 'تحميل'],
};
const ALL_KW = Object.entries(KW).flatMap(([k, ws]) => ws.map((w) => [w, k]));
const PRICE_MARK = /(?:^|\s)(?:ب|بـ|بسعر|سعر|السعر|بقيمه|قيمه|الحبه|الكرتون|للكرتون|كل)\s*$/;
const STOP = new Set(['انا', 'احنا', 'و', 'اليوم', 'امس', 'بكره', 'الصبح', 'العصر', 'المغرب', 'الليل', 'قد', 'لقد', 'تم', 'ثم', 'بعدين', 'كمان', 'برضو', 'ايضا', 'منه', 'منها']);
const UNIT_WORDS = /^(كرتون|كراتين|كرتونه|حبه|حبات|صندوق|صناديق|كيلو|كيلوات|كيس|اكياس|طن|ريال|ريالات|دولار|جنيه|كوين|قطعه|قطع|علبه|علب)$/;

function findKeyword(words) {
  for (let i = 0; i < words.length; i++) {
    const w = words[i].replace(/^و(?=..)/, '');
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
  const parts = text.split(/\s*[،,؛;\n]+\s*|\s+(?:و\s*)?(?:بعدين|ثم)\s+/).filter(Boolean);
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
  const kept = ws.map((w) => w.replace(/^ل(?=..)/, '')).filter((w) => w && !STOP.has(w) && !/^\d/.test(w) && !UNIT_WORDS.test(w));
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
        const label = words.filter((w) => !/^\d/.test(w) && !UNIT_WORDS.test(w) && !['مصروف', 'مصاريف', 'صرفت', 'صرفنا', 'صرف', 'على', 'علي', 'ب'].includes(w)).join(' ');
        e.note = label;
      }
    }
    result.push(e);
  });
  if (result.length === 1 && result[0].kind === 'note') result[0].note = raw;
  return result;
}

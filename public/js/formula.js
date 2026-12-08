// A small spreadsheet engine for the «جدول» of a page. No eval(): formulas are tokenized and parsed here.
// Supports: numbers, A1 references, ranges (A1:B5), + − × ÷ ^ %, parentheses, and the functions
// SUM/مجموع, AVERAGE/AVG/متوسط, MIN/اقل, MAX/اكبر, COUNT/عدد, ROUND/تقريب, ABS.
export const colName = (i) => { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
export const colIndex = (s) => [...s.toUpperCase()].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) - 1;
const toAscii = (s) => String(s).replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[٫]/g, '.').replace(/[×]/g, '*').replace(/[÷]/g, '/').replace(/[−]/g, '-');

const FN = {
  SUM: (a) => a.reduce((s, x) => s + x, 0),
  AVERAGE: (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0),
  MIN: (a) => (a.length ? Math.min(...a) : 0),
  MAX: (a) => (a.length ? Math.max(...a) : 0),
  COUNT: (a) => a.length,
  ROUND: (a) => { const p = 10 ** (a[1] || 0); return Math.round((a[0] || 0) * p) / p; },
  ABS: (a) => Math.abs(a[0] || 0),
};
const ALIAS = { AVG: 'AVERAGE', 'مجموع': 'SUM', 'المجموع': 'SUM', 'متوسط': 'AVERAGE', 'اقل': 'MIN', 'اكبر': 'MAX', 'عدد': 'COUNT', 'تقريب': 'ROUND' };

function tokenize(src) {
  const toks = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z]{1,2}\d{1,4}(?::[A-Za-z]{1,2}\d{1,4})?)|([A-Za-z؀-ۿ]+)(?=\s*\()|([-+*/^%(),]))/y;
  let m;
  re.lastIndex = 0;
  while (re.lastIndex < src.length) {
    const at = re.lastIndex;
    m = re.exec(src);
    if (!m) { if (/^\s*$/.test(src.slice(at))) break; throw new Error('syntax'); }
    if (m[1]) toks.push({ t: 'n', v: Number(m[1]) });
    else if (m[2]) toks.push({ t: 'ref', v: m[2].toUpperCase() });
    else if (m[3]) toks.push({ t: 'fn', v: m[3] });
    else toks.push({ t: 'op', v: m[4] });
  }
  return toks;
}

export function evaluateSheet(cells) {
  const values = {};
  const state = {};
  const get = (ref) => {
    if (state[ref] === 2) return values[ref];
    if (state[ref] === 1) throw new Error('cycle');
    state[ref] = 1;
    const raw = cells[ref];
    let v;
    try { v = compute(raw); } catch (e) { v = e.message === 'cycle' ? '#دوري' : '#خطأ'; }
    values[ref] = v; state[ref] = 2;
    return v;
  };
  const num = (ref) => { const v = get(ref); if (typeof v === 'string' && v.startsWith('#')) throw new Error(v === '#دوري' ? 'cycle' : 'err'); return typeof v === 'number' ? v : 0; };
  const range = (r) => {
    const [a, b] = r.split(':');
    const pa = a.match(/^([A-Z]+)(\d+)$/), pb = b.match(/^([A-Z]+)(\d+)$/);
    const c1 = Math.min(colIndex(pa[1]), colIndex(pb[1])), c2 = Math.max(colIndex(pa[1]), colIndex(pb[1]));
    const r1 = Math.min(+pa[2], +pb[2]), r2 = Math.max(+pa[2], +pb[2]);
    if ((c2 - c1 + 1) * (r2 - r1 + 1) > 5000) throw new Error('err');
    const out = [];
    for (let c = c1; c <= c2; c++) for (let r = r1; r <= r2; r++) {
      const ref = colName(c) + r;
      if (cells[ref] === undefined || cells[ref] === '') continue;
      const v = get(ref);
      if (typeof v === 'number') out.push(v);
      else if (typeof v === 'string' && v.startsWith('#')) throw new Error(v === '#دوري' ? 'cycle' : 'err');
    }
    return out;
  };
  function compute(raw) {
    if (raw === undefined || raw === null || raw === '') return '';
    const s = String(raw).trim();
    if (!s.startsWith('=')) {
      const n = toAscii(s).replace(/,/g, '');
      return /^-?\d+(\.\d+)?$/.test(n) ? Number(n) : s;
    }
    const toks = tokenize(toAscii(s.slice(1)));
    let i = 0;
    const peek = () => toks[i];
    const eat = (v) => { if (!toks[i] || toks[i].v !== v) throw new Error('syntax'); i++; };
    const expr = () => { let v = term(); while (peek() && (peek().v === '+' || peek().v === '-')) { const op = toks[i++].v; const r = term(); v = op === '+' ? v + r : v - r; } return v; };
    const term = () => { let v = power(); while (peek() && (peek().v === '*' || peek().v === '/')) { const op = toks[i++].v; const r = power(); if (op === '/' && r === 0) throw new Error('err'); v = op === '*' ? v * r : v / r; } return v; };
    const power = () => { let v = unary(); if (peek() && peek().v === '^') { i++; v = v ** power(); } return v; };
    const unary = () => { if (peek() && peek().v === '-') { i++; return -unary(); } if (peek() && peek().v === '+') { i++; return unary(); } let v = atom(); if (peek() && peek().v === '%') { i++; v /= 100; } return v; };
    const atom = () => {
      const tk = toks[i++];
      if (!tk) throw new Error('syntax');
      if (tk.t === 'n') return tk.v;
      if (tk.t === 'ref') { if (tk.v.includes(':')) throw new Error('syntax'); return num(tk.v); }
      if (tk.v === '(') { const v = expr(); eat(')'); return v; }
      if (tk.t === 'fn') {
        const name = ALIAS[tk.v] || ALIAS[tk.v.toUpperCase()] || tk.v.toUpperCase();
        const fn = FN[name];
        if (!fn) throw new Error('err');
        eat('(');
        const args = [];
        while (peek() && peek().v !== ')') {
          if (peek().t === 'ref' && peek().v.includes(':') && (!toks[i + 1] || toks[i + 1].v === ',' || toks[i + 1].v === ')')) args.push(...range(toks[i++].v));
          else args.push(expr());
          if (peek() && peek().v === ',') i++;
        }
        eat(')');
        return fn(args);
      }
      throw new Error('syntax');
    };
    const v = expr();
    if (i !== toks.length) throw new Error('syntax');
    if (!Number.isFinite(v)) throw new Error('err');
    return Math.round(v * 1e9) / 1e9;
  }
  for (const ref of Object.keys(cells)) get(ref);
  return values;
}

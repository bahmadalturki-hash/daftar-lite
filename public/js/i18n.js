// Languages. English is the default; Arabic and Portuguese are chosen on the sign-in screen or in Settings.
// The Arabic text in the code is the key: T('حفظ') gives «Save» in English, «Salvar» in Portuguese and itself in Arabic.
// The choice is kept on this device only.
import { EN, EN_PATTERNS } from './i18n-en.js';
import { PT, PT_PATTERNS } from './i18n-pt.js';

export const LANGS = [{ k: 'en', label: 'English' }, { k: 'ar', label: 'العربية' }, { k: 'pt', label: 'Português' }];
const DICT = { en: EN, pt: PT, ar: null };
const PATTERNS = { en: EN_PATTERNS, pt: PT_PATTERNS }[lang0()]?.map(([re, to]) => [new RegExp(re), to]) || [];
function lang0() { const v = stored(); return v === 'ar' || v === 'pt' ? v : 'en'; }

function stored() { try { return localStorage.getItem('lang'); } catch { return null; } }
export const lang = LANGS.some((l) => l.k === stored()) ? stored() : 'en';
export const rtl = lang === 'ar';
/** Locales for dates (always the Gregorian calendar with Latin digits) and for the browser's dictation. */
export const LOC = { ar: 'ar-SA-u-nu-latn', en: 'en-GB', pt: 'pt-BR' }[lang];
export const LOCG = { ar: 'ar-SA-u-ca-gregory-nu-latn', en: 'en-GB', pt: 'pt-BR' }[lang];
export const SPEECH = { ar: 'ar-SA', en: 'en-US', pt: 'pt-BR' }[lang];

/** Translate. «{0}», «{1}» are filled from the extra arguments; a «#hint» at the end of a key only tells two meanings apart. */
export function T(key, ...args) {
  if (key === null || key === undefined || key === '') return '';
  const k = String(key);
  const d = DICT[lang];
  let out;
  if (!d) out = k.replace(/#[a-z]+$/, '');
  else if (Object.hasOwn(d, k)) out = d[k];
  else {
    out = k.replace(/#[a-z]+$/, '');
    // a message the server put together: translate the frame and the words inside it
    for (const [re, to] of PATTERNS) { const m = re.exec(k); if (m) { out = to.replace(/\$(\d)/g, (_, i) => T(m[+i])); break; } }
  }
  if (args.length) out = out.replace(/\{(\d)\}/g, (_, i) => String(args[+i] ?? ''));
  return out;
}

export function setLang(k) {
  if (!LANGS.some((l) => l.k === k) || k === lang) return;
  try { localStorage.setItem('lang', k); } catch { /* private mode: stays for this visit only */ }
  location.reload();
}

if (typeof document !== 'undefined') {
  document.documentElement.lang = lang;
  document.documentElement.dir = rtl ? 'rtl' : 'ltr';
  document.title = T('دفتر ليو بيتا');
}

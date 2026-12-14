// this_file: lib/money.js
const symbolCodes = {
  $: 'USD', 'US$': 'USD', 'CA$': 'CAD', 'AU$': 'AUD',
  '€': 'EUR', '£': 'GBP', 'ZŁ': 'PLN', '¥': 'JPY',
};
const currencyToken = 'US\\$|CA\\$|AU\\$|[A-Z]{3}|ZŁ|[$€£¥]';
const monetary = new RegExp(
  `^(?:(${currencyToken}) *)?([+-]? *[0-9][0-9., ]*?)(?: *(${currencyToken}))?$`,
);

function parseDigits(value) {
  const punctuation = value.match(/[.,]/g) ?? [];
  const last = punctuation.at(-1);
  const decimal = last && value.length - value.lastIndexOf(last) <= 3 ? last : null;
  let digits = value;
  let fraction = '';
  if (decimal) {
    const split = value.lastIndexOf(decimal);
    digits = value.slice(0, split);
    fraction = value.slice(split + 1);
    if (!/^\d{1,2}$/.test(fraction) || digits.includes(decimal)) return null;
  }
  if (!/^\d+$/.test(digits) && !/^\d{1,3}([., ])\d{3}(?:\1\d{3})*$/.test(digits)) {
    return null;
  }
  const amount = Number(digits.replace(/[., ]/g, '') + (fraction ? `.${fraction}` : ''));
  return Number.isFinite(amount) ? amount : null;
}

/** Interpret a standalone portal amount, returning null when it is ambiguous. */
export function parseMoney(value, fallbackCurrency) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  let text = String(value).trim().replace(/\s+/gu, ' ').replaceAll('−', '-').toUpperCase();
  let sign = 1;
  if (text.startsWith('(') && text.endsWith(')')) {
    sign = -1;
    text = text.slice(1, -1).trim();
  } else if (text.startsWith('-')) {
    sign = -1;
    text = text.slice(1).trimStart();
  }
  const parts = monetary.exec(text);
  if (!parts) return null;
  const [, prefix, rawDigits, suffix] = parts;
  const code = (token) => symbolCodes[token] ?? token;
  if (prefix && suffix && code(prefix) !== code(suffix)) return null;
  const currency = code(prefix ?? suffix ?? fallbackCurrency);
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return null;
  if (rawDigits.startsWith('-') && sign === -1) return null;
  if (rawDigits.startsWith('-')) sign = -1;
  const amount = parseDigits(rawDigits.replace(/^[+-] */, ''));
  return amount === null ? null : { amount: sign * amount, currency };
}

// this_file: lib/magnific.js
import { isAbsolute } from 'node:path';
import { ArgumentError, AuthRequiredError, CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { assertHost } from './guard.js';
import { fetchPdfInPage } from './download.js';
import { invoiceInput } from './invoice-input.js';
import { parseMoney } from './money.js';
import { toIsoDate } from './dates.js';

export const DOMAIN = 'www.magnific.com';
export const BILLING = 'https://www.magnific.com/user/my-subscriptions';
const API = '/user/api/my-subscriptions';
const DOWNLOAD = `${API}/invoices/download`;
export const SITE = 'vexy-magnific';

function magnificLogin() {
  return location.origin !== 'https://www.magnific.com'
    || /\/(?:login|sign-in|signin)(?:\/|$)/i.test(location.pathname)
    || Boolean(document.querySelector('input[type="password"]'));
}

// Serialize this function into the page. Return only billing fields that the
// caller uses; the API's other fields stay inside the page context.
export async function readMagnificBilling(resource, cursor) {
  if (
    location.origin !== 'https://www.magnific.com'
    || /\/(?:login|sign-in|signin)(?:\/|$)/i.test(location.pathname)
    || document.querySelector('input[type="password"]')
  ) return { login: true };
  const path = '/user/api/my-subscriptions' + (resource === 'invoices' ? '/invoices' : '');
  const url = new URL(path, location.origin);
  if (cursor) url.searchParams.set('cursor', cursor);
  const response = await fetch(url.href, { method: 'GET', credentials: 'same-origin', redirect: 'manual', signal: AbortSignal.timeout(15000) });
  if ([401, 403].includes(response.status)) return { login: true };
  if (!response.ok) return { error: true };
  let body;
  try {
    body = await response.json();
  } catch {
    return { error: true };
  }
  const scalar = (value) => ['string', 'number'].includes(typeof value) ? value : null;
  if (resource === 'invoices') {
    if (!Array.isArray(body?.invoices)) return { error: true };
    return {
      invoices: body.invoices.map((row) => ({
        id: scalar(row?.invoiceId),
        date: scalar(row?.invoiceDate),
        amount: scalar(row?.invoiceAmountCalculated),
        currency: scalar(row?.invoiceCurrency),
        status: scalar(row?.invoiceStatus),
      })),
      hasMore: body.hasMore === true || body.hasMore === false ? body.hasMore : null,
      nextCursor: scalar(body.nextCursor),
    };
  }
  if (!Array.isArray(body?.purchases)) return { error: true };
  const active = body.purchases.filter((row) => /^(active|subscribed)$/i.test(row?.purchaseStatus ?? ''));
  const purchase = active.length === 1 ? active[0] : body.purchases.length === 1 ? body.purchases[0] : null;
  const product = purchase?.purchaseProduct;
  const name = typeof product?.productName === 'string' ? product.productName : null;
  const lines = (document.body?.innerText ?? '').split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const planLine = name ? lines.find((line) => line.toLowerCase().startsWith(name.toLowerCase() + ' ')) : null;
  const price = planLine?.match(/[-–]\s*((?:[A-Z]{3}\s+|[$€£]\s*)\d[\d,. ]*)/i)?.[1]?.trim();
  const prices = product?.productPrices;
  // The API returns a single price object (priceAmountCalculated is in major units); older shapes used a one-element array.
  const structured = Array.isArray(prices) ? (prices.length === 1 ? prices[0] : null) : prices;
  const priceAmount = structured?.amount ?? structured?.priceAmountCalculated;
  const priceCurrency = structured?.currency ?? structured?.priceCurrency;
  let available = null;
  for (const [index, line] of lines.entries()) {
    const value = /^[\d,. ]+(?:[KM])?$/i;
    const match = line.match(/^([\d,. ]+(?:[KM])?)\s+Available(?: credits)?$/i)
      ?? line.match(/^Available(?: credits)?\s*[:–-]?\s*([\d,. ]+(?:[KM])?)$/i);
    if (match) {
      available = match[1];
      break;
    }
    if (!/^Available(?: credits)?$/i.test(line)) continue;
    if (value.test(lines[index + 1] ?? '')) {
      available = lines[index + 1];
      break;
    }
    if (value.test(lines[index - 1] ?? '')) {
      available = lines[index - 1];
      break;
    }
  }
  return {
    name,
    renewal: scalar(purchase?.purchaseNextBillingDate),
    price,
    priceAmount: typeof priceAmount === 'number' ? priceAmount : null,
    priceCurrency: typeof priceCurrency === 'string' ? priceCurrency : null,
    available,
  };
}

async function billing(page, resource, cursor = null) {
  let payload;
  try {
    payload = await page.evaluate(readMagnificBilling, resource, cursor);
  } catch {
    throw new CommandExecutionError('Could not read the Magnific billing endpoint');
  }
  if (payload?.login) throw new AuthRequiredError(DOMAIN);
  if (!payload || payload.error) throw new CommandExecutionError('Magnific billing returned an unexpected response');
  return payload;
}

function downloadUrl(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(id)) {
    throw new ArgumentError('Expected a Magnific invoice number');
  }
  const url = new URL(DOWNLOAD, BILLING);
  url.searchParams.set('invoiceId', id);
  return url.href;
}

function invoiceDate(value) {
  if (typeof value !== 'number') return toIsoDate(value);
  const date = new Date(value < 1e11 ? value * 1000 : value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString().slice(0, 10);
}

function invoiceRow(row) {
  const date = invoiceDate(row.date);
  const amount = typeof row.currency === 'string' && parseMoney(row.amount, row.currency.toUpperCase());
  if (!date || !amount) throw new CommandExecutionError('Could not parse a Magnific invoice date or amount');
  const status = typeof row.status === 'string' ? row.status.trim() : '';
  return { number: row.id, date, ...amount, ...(status ? { status } : {}), pdf_url: downloadUrl(row.id) };
}

export async function magnificInvoices(page) {
  const rows = new Map();
  const cursors = new Set();
  let cursor = null;
  while (true) {
    const payload = await billing(page, 'invoices', cursor);
    if (!Array.isArray(payload.invoices) || typeof payload.hasMore !== 'boolean') {
      throw new CommandExecutionError('Magnific invoice pagination data changed');
    }
    for (const invoice of payload.invoices) {
      const row = invoiceRow(invoice);
      rows.set(row.number, row);
    }
    if (!payload.hasMore) break;
    cursor = Number.isFinite(payload.nextCursor) ? String(payload.nextCursor) : payload.nextCursor;
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) {
      throw new CommandExecutionError('Magnific invoice pagination did not advance');
    }
    cursors.add(cursor);
  }
  if (!rows.size) throw new EmptyResultError(`${SITE} invoices`);
  return [...rows.values()];
}

export async function magnificInvoicePdf(page, args) {
  const { out } = args;
  let { url, number } = invoiceInput(args);
  if (typeof out !== 'string' || !isAbsolute(out)) throw new ArgumentError('Use an absolute --out file path');
  if (url) {
    const invoice = assertHost(url, [DOMAIN]);
    if (invoice.pathname !== DOWNLOAD || invoice.searchParams.getAll('invoiceId').length !== 1) {
      throw new ArgumentError('Expected the Magnific invoice download endpoint');
    }
    number = invoice.searchParams.get('invoiceId');
  }
  const source = downloadUrl(number);
  if (await page.evaluate(magnificLogin)) throw new AuthRequiredError(DOMAIN);
  return [await fetchPdfInPage(page, source, out)];
}

function creditValue(text) {
  if (typeof text !== 'string') return null;
  const value = text.trim().replace(/ /g, '').match(/^([\d,.]+)([KM])?$/i);
  if (!value) return null;
  const suffix = value[2]?.toUpperCase();
  const amount = suffix
    ? Number(value[1].replace(/,(\d{1,2})$/, '.$1').replace(/,/g, ''))
    : Number(value[1].replace(/,/g, ''));
  if (!Number.isFinite(amount)) return null;
  return amount * (suffix === 'M' ? 1000000 : suffix === 'K' ? 1000 : 1);
}

export async function magnificCredits(page) {
  const payload = await billing(page, 'plan');
  const balance = creditValue(payload.available);
  const date = invoiceDate(payload.renewal);
  const price = parseMoney(payload.price) ?? (
    payload.priceCurrency ? parseMoney(payload.priceAmount, payload.priceCurrency) : null
  );
  const row = {
    ...(balance === null ? {} : { balance, currency: 'credits' }),
    ...(payload.name ? { plan: payload.name } : {}),
    ...(date ? { renews_on: date } : {}),
    ...(price ? { price: price.amount, price_currency: price.currency } : {}),
  };
  if (!Object.keys(row).length) throw new EmptyResultError(`${SITE} credits`);
  return [row];
}

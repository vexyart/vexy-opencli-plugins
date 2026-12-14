// this_file: lib/stripe-portal.js
import { Strategy } from '@jackwener/opencli/registry';
import { AuthRequiredError, CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { toIsoDate } from './dates.js';
import { fetchPdfFromNode } from './download.js';
import { invoiceInput } from './invoice-input.js';
import { parseMoney } from './money.js';
import { isStripeInvoiceUrl, toStripePdfUrl } from './stripe.js';
import { moneyAfterLabel, rowsByHeaders } from './table.js';

const STRIPE_DOWNLOAD_HOSTS = ['pay.stripe.com'];
const SIGN_IN = [
  'input[type="password"]',
  'form input[autocomplete="username"]',
  'form input[autocomplete="email"]',
  'form[action*="login"]',
].join(', ');
const INVOICE_COLUMNS = ['number', 'date', 'amount', 'currency', 'status', 'pdf_url'];
const CREDIT_COLUMNS = ['balance', 'currency'];
const SETTLE_SECONDS = 15;
const POLL_SECONDS = 0.4;
const STABLE_EMPTY_READS = 6;

function signedOut(host, signInSelector) {
  const path = location.pathname.toLowerCase();
  return location.origin !== `https://${host}`
    || /(?:^|\/)(?:auth|login|sign-?in)(?:\/|$)/.test(path)
    || Boolean(document.querySelector(signInSelector));
}

export async function assertSignedIn(page, host) {
  if (await page.evaluate(signedOut, host, SIGN_IN)) {
    throw new AuthRequiredError(host);
  }
}

async function waitForBillingPage(page, host, selector) {
  await assertSignedIn(page, host);
  // A logged-in dashboard can load the relevant section after page navigation.
  await page.wait({ selector: `${selector}, ${SIGN_IN}`, timeout: 12 }).catch(() => undefined);
  await assertSignedIn(page, host);
}

/**
 * SPA dashboards render skeletons ("Loading", empty cells) before data arrives.
 * Re-read until `ready(result)` holds or the deadline passes; return the last read.
 */
export async function settle(page, read, ready, host, seconds = SETTLE_SECONDS) {
  const deadline = Date.now() + seconds * 1000;
  let result = await read();
  let empties = 0;
  // A result that stays an empty list is a genuinely empty table, not a skeleton.
  while (!ready(result) && Date.now() < deadline && empties < STABLE_EMPTY_READS) {
    empties = Array.isArray(result) && !result.length ? empties + 1 : 0;
    await page.wait({ time: POLL_SECONDS });
    await assertSignedIn(page, host);
    result = await read();
  }
  return result;
}

const cellReady = cell => Boolean(cell?.text) && !/^loading/i.test(cell.text);

export function invoiceRow({ number, date, amount, status, url }) {
  const isoDate = toIsoDate(date);
  const money = parseMoney(amount);
  if (!number?.trim() || !isoDate || !money || !isStripeInvoiceUrl(url)) {
    throw new CommandExecutionError('An invoice row has invalid billing fields');
  }
  return {
    number: number.trim(),
    date: isoDate,
    amount: money.amount,
    currency: money.currency,
    ...(status?.trim() ? { status: status.trim() } : {}),
    pdf_url: toStripePdfUrl(url),
  };
}

// Prefer the portal's own Stripe host, but accept the other Stripe invoice host
// (Anthropic mixes pay.stripe.com paid invoices with invoice.stripe.com credit-grant ones).
function findStripeUrl(links, host) {
  const valid = links.filter(({ href }) => isStripeInvoiceUrl(href));
  const own = valid.filter(({ href }) => new URL(href).hostname === host);
  const pool = own.length ? own : valid;
  return pool.find(({ href }) => new URL(href).pathname.endsWith('/pdf'))?.href ?? pool[0]?.href;
}

export async function readInvoiceTable(page, site, { headers, stripeHost }) {
  await waitForBillingPage(page, site.host, 'table');
  const rows = await settle(
    page,
    () => page.evaluate(rowsByHeaders, Object.values(headers)),
    found => Array.isArray(found) && found.some(row => cellReady(row[headers.date]) && cellReady(row[headers.amount])),
    site.host,
  );
  if (!Array.isArray(rows)) throw new CommandExecutionError('Invoice table was unreadable');
  return rows.flatMap(row => {
    const links = Object.values(row).flatMap(cell => cell.links);
    const url = findStripeUrl(links, stripeHost);
    if (!url) return []; // Non-invoice rows include promotional grants.
    return [invoiceRow({
      number: row[headers.number].text,
      date: row[headers.date].text,
      amount: row[headers.amount].text,
      status: row[headers.status].text,
      url,
    })];
  });
}

async function readCredits(page, site) {
  await waitForBillingPage(page, site.host, 'main');
  const balance = await settle(
    page,
    () => page.evaluate(moneyAfterLabel, site.balanceLabel),
    found => Boolean(parseMoney(found)),
    site.host,
  );
  const money = parseMoney(balance);
  if (!money) throw new EmptyResultError(`${site.name} credits`, 'Purchased balance was not found');
  return [{ balance: money.amount, currency: money.currency }];
}

async function listInvoices(page, site) {
  const rows = await site.readInvoices(page, site);
  if (!rows.length) throw new EmptyResultError(`${site.name} invoices`, 'No downloadable invoices found');
  return rows;
}

async function invoicePdf(page, site, args) {
  const { url, number } = invoiceInput(args);
  let link = url;
  await assertSignedIn(page, site.host);
  if (number) {
    const matches = (await listInvoices(page, site)).filter(row => row.number === String(number));
    if (matches.length !== 1) throw new EmptyResultError(`${site.name} invoice-pdf`, 'Invoice number did not identify one document');
    link = matches[0].pdf_url;
  }
  return [await fetchPdfFromNode(toStripePdfUrl(link), args.out, STRIPE_DOWNLOAD_HOSTS)];
}

export function stripePortalCommands(site) {
  const common = {
    site: site.name,
    access: 'read',
    domain: site.host,
    strategy: Strategy.COOKIE,
    defaultWindowMode: 'background',
  };
  return [
    {
      ...common,
      name: 'invoices',
      description: 'List downloadable billing invoices',
      navigateBefore: site.invoicesUrl,
      args: [],
      columns: INVOICE_COLUMNS,
      func: page => listInvoices(page, site),
    },
    {
      ...common,
      name: 'invoice-pdf',
      description: 'Download one billing invoice to an exclusive output file',
      navigateBefore: site.invoicesUrl,
      args: [
        { name: 'url', type: 'str', help: 'Stripe invoice URL' },
        { name: 'number', type: 'str', help: 'Invoice number from the invoices list' },
        { name: 'out', type: 'str', required: true, help: 'Absolute output PDF path' },
      ],
      columns: ['path', 'bytes', 'sha256'],
      func: (page, args) => invoicePdf(page, site, args),
    },
    {
      ...common,
      name: 'credits',
      description: 'Read purchased credit balance and currency',
      navigateBefore: site.creditsUrl,
      args: [],
      columns: CREDIT_COLUMNS,
      func: page => readCredits(page, site),
    },
  ];
}

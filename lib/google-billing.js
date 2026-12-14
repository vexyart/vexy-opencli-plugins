// this_file: lib/google-billing.js
// Google Cloud billing documents. The console lists billing accounts at
// /billing; each account's /billing/<id>/invoices page embeds the Google
// Payments document center as a cross-origin frame, read through the bridge's
// frame evaluation. Read-only: it pages through the table and never selects,
// downloads or edits a document.
import { AuthRequiredError, CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { toIsoDate } from './dates.js';
import { parseMoney } from './money.js';

export const GOOGLE_BILLING = {
  start: 'https://console.cloud.google.com/billing',
  host: 'console.cloud.google.com',
  frameHost: 'payments.google.com',
  framePath: /\/documentcenter$/,
};
const ACCOUNT_PATH = /^\/billing\/([0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6})$/;
const MAX_PAGES = 100;
const FRAME_WAIT_MS = 30000;
const POLL_MS = 1000;

/** Browser callback: where the console page is and which billing accounts it links. */
export function readConsole() {
  const pattern = /^\/billing\/[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$/;
  const accounts = [...new Set([...document.querySelectorAll('a[href]')]
    .map((anchor) => new URL(anchor.href, location.href))
    .filter((url) => url.host === location.host && pattern.test(url.pathname))
    .map((url) => url.pathname.split('/')[2]))];
  return { host: location.host, path: location.pathname, accounts };
}

// Frame scripts are strings: evaluateInFrame takes source, not a function.
export const READ_TABLE = `JSON.stringify((() => {
  const text = (node) => (node?.textContent || '').replace(/\\s+/g, ' ').trim();
  // The document table is the one holding data rows; date pickers reuse the header class.
  const tables = [...document.querySelectorAll('table')]
    .filter((table) => table.querySelector('tr.b3id-widget-table-data-row'));
  const table = tables.length === 1 ? tables[0] : null;
  const headers = table ? [...table.querySelectorAll('tr.b3id-widget-table-header-row > *')].map(text) : [];
  const dataRows = table ? [...table.querySelectorAll('tr.b3id-widget-table-data-row')] : [];
  // The pagination footer is a data-row with one cell spanning the table: "1 to 10 of 10".
  const isFooter = (row) => row.querySelectorAll(':scope > td').length === 1 && row.querySelector('td').colSpan > 1;
  const footer = dataRows.filter(isFooter).map(text).join(' ');
  const range = /(\d+)\s+to\s+(\d+)\s+of\s+(\d+)/.exec(footer);
  const rows = dataRows.filter((row) => !isFooter(row))
    .map((row) => [...row.querySelectorAll(':scope > td')].map(text));
  const next = [...document.querySelectorAll('[role=button],button')]
    .find((control) => (control.getAttribute('aria-label') || text(control)) === 'Next page');
  const enabled = Boolean(next) && next.getAttribute('aria-disabled') !== 'true' && !next.disabled;
  return { path: location.pathname, headers, rows, next: enabled, total: range ? Number(range[3]) : null };
})())`;

export const CLICK_NEXT = `(() => {
  const next = [...document.querySelectorAll('[role=button],button')]
    .find((control) => (control.getAttribute('aria-label') || control.textContent.trim()) === 'Next page');
  if (!next || next.getAttribute('aria-disabled') === 'true' || next.disabled) return false;
  next.click();
  return true;
})()`;

const unwrap = (value) => (typeof value === 'string' ? JSON.parse(value) : value);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Project one table page into rows; refuses a table whose columns it cannot name. */
export function projectTable(table, account) {
  const column = (label) => table.headers.findIndex((header) => header === label);
  const date = column('Issue date');
  const type = column('Document type');
  const amount = column('Amount');
  if (date < 0 || type < 0 || amount < 0) {
    throw new CommandExecutionError('The Google Payments document table changed its columns.');
  }
  return table.rows.map((cells) => {
    if (cells.length !== table.headers.length) {
      throw new CommandExecutionError('A Google Payments document row does not match the table header.');
    }
    const money = parseMoney(cells[amount]);
    const iso = toIsoDate(cells[date]);
    if (!iso || !money) {
      throw new CommandExecutionError('A Google Payments document row lacks a readable date or amount.');
    }
    // The document center shows no document number; the portal pipeline keys such rows by date and amount.
    return {
      billing_account: account,
      number_missing: true,
      date: iso,
      type: cells[type],
      amount: money.amount,
      currency: money.currency,
    };
  });
}

async function documentFrame(page) {
  const deadline = Date.now() + FRAME_WAIT_MS;
  while (Date.now() < deadline) {
    const frames = await page.frames();
    const index = frames.findIndex((frame) => {
      try {
        const url = new URL(frame.url);
        return url.host === GOOGLE_BILLING.frameHost && GOOGLE_BILLING.framePath.test(url.pathname);
      } catch {
        return false;
      }
    });
    if (index >= 0) {
      const table = unwrap(await page.evaluateInFrame(READ_TABLE, index));
      if (table?.headers?.length) return { index, table };
    }
    await pause(POLL_MS);
  }
  throw new CommandExecutionError('The Google Payments document center did not load.');
}

async function accountDocuments(page, account) {
  await page.goto(`https://${GOOGLE_BILLING.host}/billing/${account}/invoices`);
  let { index, table } = await documentFrame(page);
  const rows = [];
  const seen = new Set();
  for (let pageNumber = 0; ; pageNumber += 1) {
    const signature = JSON.stringify(table.rows);
    if (seen.has(signature) || pageNumber >= MAX_PAGES) {
      throw new CommandExecutionError('The Google Payments paginator repeated a page.');
    }
    seen.add(signature);
    rows.push(...projectTable(table, account));
    if (!table.next || !unwrap(await page.evaluateInFrame(CLICK_NEXT, index))) {
      if (table.total !== null && table.total !== rows.length) {
        throw new CommandExecutionError(`Google Payments shows ${table.total} documents; ${rows.length} were read.`);
      }
      return rows;
    }
    const deadline = Date.now() + FRAME_WAIT_MS;
    do {
      await pause(POLL_MS);
      table = unwrap(await page.evaluateInFrame(READ_TABLE, index));
    } while ((JSON.stringify(table.rows) === signature || !table.headers?.length) && Date.now() < deadline);
  }
}

/** List every billing document of every billing account the signed-in user sees. */
export async function listGoogleDocuments(page) {
  await page.goto(GOOGLE_BILLING.start);
  // The console renders its account links after load; wait for them before calling the list empty.
  let state = await page.evaluate(readConsole);
  const deadline = Date.now() + FRAME_WAIT_MS;
  while (state?.host === GOOGLE_BILLING.host && !state.accounts.length && Date.now() < deadline) {
    await pause(POLL_MS);
    state = await page.evaluate(readConsole);
  }
  if (state?.host !== GOOGLE_BILLING.host) {
    throw new AuthRequiredError(GOOGLE_BILLING.host, undefined, `Please sign in at ${GOOGLE_BILLING.start}`);
  }
  if (!state.accounts.length) throw new EmptyResultError('vexy-google billing accounts');
  const rows = [];
  for (const account of state.accounts) rows.push(...await accountDocuments(page, account));
  if (!rows.length) throw new EmptyResultError('vexy-google invoices');
  return rows;
}

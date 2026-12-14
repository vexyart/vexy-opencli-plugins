// this_file: lib/openrouter.js
import { AuthRequiredError, CommandExecutionError, TimeoutError } from '@jackwener/opencli/errors';
import { assertSignedIn, invoiceRow } from './stripe-portal.js';

const TRANSACTIONS = '[aria-label="Recent Transactions"]';
const FETCH_SECONDS = 8;
const NAVIGATION_GRACE_MS = 250;

function routerPageRows(sectionSelector) {
  const section = document.querySelector(sectionSelector);
  const headers = [...(section?.querySelectorAll('thead th') ?? [])]
    .map(cell => cell.textContent.trim().toLowerCase());
  const dateIndex = headers.indexOf('date');
  const amountIndex = headers.indexOf('amount');
  if (dateIndex < 0 || amountIndex < 0) return null;
  return [...section.querySelectorAll('tbody tr')].flatMap((row, index) => {
    const viewInvoice = [...row.querySelectorAll('button')]
      .some(button => button.textContent.trim() === 'View Invoice' && !button.disabled);
    if (!viewInvoice) return [];
    return [{
      index,
      date: row.cells[dateIndex]?.textContent.trim(),
      amount: row.cells[amountIndex]?.textContent.trim(),
    }];
  });
}

async function routerInvoiceLink(sectionSelector, index, timeoutMs, graceMs) {
  // OpenCLI serializes this function for the page, so its constants stay local.
  const POLL_MS = 50;
  const row = document.querySelector(sectionSelector)?.querySelectorAll('tbody tr')[index];
  const buttons = [...(row?.querySelectorAll('button') ?? [])].filter(button => (
    button.textContent.trim() === 'View Invoice' && !button.disabled
  ));
  if (location.origin !== 'https://openrouter.ai' || buttons.length !== 1) return { invalidRow: true };
  const button = buttons[0];
  if (button.form && button.type !== 'button') return { invalidRow: true };

  const linkPath = /^\/api\/frontend\/v1\/private\/billing\/credits\/(\d+)\/invoice-link$/;
  const started = performance.now();
  const anchorPrototype = HTMLAnchorElement.prototype;
  const originalOpen = Object.getOwnPropertyDescriptor(window, 'open');
  const originalClick = Object.getOwnPropertyDescriptor(anchorPrototype, 'click');
  const restore = (target, key, descriptor) => {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  };
  // The invoice action can open a Stripe window or a temporary download anchor.
  // Observe only the same-origin invoice-link GET, leaving this tab on billing.
  // The page's own late popup, anchor click or navigation is the observable end of its handler.
  let watching = false;
  let observed = false;
  const intercept = () => { observed ||= watching; };
  const preventAnchorNavigation = event => {
    if (event.target instanceof Element && event.target.closest('a')) {
      event.preventDefault();
      intercept();
    }
  };
  const cancelNavigation = event => {
    event.preventDefault();
    intercept();
  };
  const findRequest = () => performance.getEntriesByType('resource').find(entry => {
    const url = new URL(entry.name);
    return entry.startTime >= started && url.origin === location.origin && linkPath.test(url.pathname);
  });

  let request;
  try {
    window.open = () => {
      intercept();
      return null;
    };
    anchorPrototype.click = () => intercept();
    document.addEventListener('click', preventAnchorNavigation, true);
    window.navigation?.addEventListener('navigate', cancelNavigation);
    button.click();
    watching = true;

    while (!(request = findRequest()) && performance.now() - started < timeoutMs) {
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
    if (!request) return { timedOut: true };

    const { pathname } = new URL(request.name);
    const number = linkPath.exec(pathname)[1];
    try {
      const response = await fetch(pathname, {
        method: 'GET', credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { status: response.status };
      }
      return { number, url: (await response.json())?.data?.url };
    } catch (error) {
      return { timedOut: error instanceof DOMException && error.name === 'TimeoutError' };
    }
  } finally {
    // Resource timings can appear before the portal's own promise has handled
    // its body. Keep suppressing until its late popup, click or navigation is
    // observed, bounded by the timeout on both the poll count and the page clock
    // (timers in a throttled background tab fire far later than asked), then for
    // a short grace period that covers the rest of the same handler.
    try {
      const waitStart = performance.now();
      for (let waited = 0; request && !observed && waited < timeoutMs &&
        performance.now() - waitStart < timeoutMs; waited += POLL_MS) {
        await new Promise(resolve => setTimeout(resolve, POLL_MS));
      }
      await new Promise(resolve => setTimeout(resolve, graceMs));
    } finally {
      window.navigation?.removeEventListener('navigate', cancelNavigation);
      document.removeEventListener('click', preventAnchorNavigation, true);
      restore(anchorPrototype, 'click', originalClick);
      restore(window, 'open', originalOpen);
    }
  }
}

export async function readOpenRouterInvoices(page, site) {
  await assertSignedIn(page, site.host);
  await page.wait({ selector: TRANSACTIONS, timeout: 12 }).catch(() => undefined);
  await assertSignedIn(page, site.host);
  const transactions = await page.evaluate(routerPageRows, TRANSACTIONS);
  if (!Array.isArray(transactions)) throw new CommandExecutionError('OpenRouter transaction headers were not found');

  const rows = [];
  for (const transaction of transactions) {
    const result = await page.evaluate(
      routerInvoiceLink, TRANSACTIONS, transaction.index, FETCH_SECONDS * 1000, NAVIGATION_GRACE_MS,
    );
    if (result?.status === 401 || result?.status === 403) throw new AuthRequiredError(site.host);
    if (result?.timedOut) throw new TimeoutError('OpenRouter invoice link', FETCH_SECONDS);
    if (!result?.number || typeof result.url !== 'string') {
      throw new CommandExecutionError('OpenRouter did not return an invoice link');
    }
    rows.push(invoiceRow({ ...transaction, number: result.number, url: result.url }));
  }
  return rows;
}

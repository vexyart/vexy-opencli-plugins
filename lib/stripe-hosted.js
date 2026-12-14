// this_file: lib/stripe-hosted.js
// Stripe customer portals list invoices without their issue date; the invoice's
// own hosted page (invoice.stripe.com/i/...) shows its number and payment or
// invoice date. These helpers read that page; opening it changes nothing. The
// date is the payment date when the page shows one (what the books match against
// the bank), else the invoice date, as printed on the page.
import { CommandExecutionError } from '@jackwener/opencli/errors';
import { toIsoDate } from './dates.js';

const DATE_LABELS = ['Payment date', 'Invoice date', 'Date of issue', 'Date paid'];
const POLL_SECONDS = 0.5;
const SETTLE_POLLS = 30;

/** Browser callback: the hosted invoice page as trimmed, non-empty lines. */
export function readHostedInvoiceLines() {
  return {
    host: location.host,
    lines: (document.body?.innerText || '').split('\n').map((line) => line.trim()).filter(Boolean),
  };
}

/** Number and ISO date from the hosted page lines; null fields when absent. */
export function parseHostedInvoice(lines) {
  const labelled = (label) => {
    for (const [index, line] of lines.entries()) {
      if (line === label) return lines[index + 1] ?? '';
      if (line.startsWith(`${label}\t`)) return line.slice(label.length + 1).trim();
    }
    return '';
  };
  let date = null;
  for (const label of DATE_LABELS) {
    date = toIsoDate(labelled(label));
    if (date) break;
  }
  if (!date) {
    const paidOn = lines.map((line) => /^Paid on (.+)$/i.exec(line)?.[1]).find(Boolean);
    date = toIsoDate(paidOn ?? '');
  }
  return { number: labelled('Invoice number') || null, date };
}

/** Open one hosted invoice in `page` and return its number and date. */
export async function hostedInvoiceDetails(page, href) {
  if (new URL(href).hostname !== 'invoice.stripe.com') {
    throw new CommandExecutionError('Expected a Stripe-hosted invoice page.');
  }
  await page.goto(href);
  let details = { number: null, date: null };
  for (let poll = 0; poll < SETTLE_POLLS; poll += 1) {
    const state = await page.evaluate(readHostedInvoiceLines);
    if (state?.host === 'invoice.stripe.com') details = parseHostedInvoice(state.lines);
    if (details.date) return details;
    await page.wait({ time: POLL_SECONDS });
  }
  throw new CommandExecutionError(`The Stripe-hosted page of invoice ${details.number || '(no number shown)'} showed no date.`);
}

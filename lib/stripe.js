// this_file: lib/stripe.js
import { ArgumentError } from '@jackwener/opencli/errors';
import { assertHost } from './guard.js';

const invoiceHosts = ['invoice.stripe.com', 'pay.stripe.com'];
const segment = '[A-Za-z0-9_-]+';
const invoicePath = new RegExp(`^/i/(${segment})/(${segment})/?$`);
const payPath = new RegExp(`^/invoice/(${segment})/(${segment})(?:/pdf)?/?$`);

function invoiceParts(value) {
  const url = assertHost(value, invoiceHosts);
  return (url.hostname === invoiceHosts[0] ? invoicePath : payPath).exec(url.pathname);
}

export function isStripeInvoiceUrl(value) {
  try {
    return Boolean(invoiceParts(value));
  } catch {
    return false;
  }
}

export function toStripePdfUrl(value) {
  const parts = invoiceParts(value);
  if (!parts) {
    throw new ArgumentError('Expected a Stripe-hosted invoice URL.');
  }
  const [, account, token] = parts;
  return `https://pay.stripe.com/invoice/${account}/${token}/pdf?s=ap`;
}

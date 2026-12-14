// this_file: vexy-stripe.js
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError } from '@jackwener/opencli/errors';
import { invoiceInput } from './lib/invoice-input.js';
import { fetchPdfFromNode } from './lib/download.js';
import { toStripePdfUrl } from './lib/stripe.js';

cli({
  site: 'vexy-stripe',
  name: 'invoice-pdf',
  description: 'Download one Stripe-hosted invoice PDF',
  access: 'read',
  strategy: Strategy.PUBLIC,
  browser: false,
  navigateBefore: false,
  defaultWindowMode: 'background',
  args: [
    { name: 'url', positional: true, help: 'Stripe-hosted invoice URL; alternatively use VEXY_INVOICE_URL' },
    { name: 'out', required: true, help: 'Absolute destination PDF path' },
  ],
  columns: ['path', 'bytes', 'sha256'],
  func: async (args) => {
    const { url } = invoiceInput(args);
    if (!url) throw new ArgumentError('A Stripe-hosted invoice URL is required.');
    return [await fetchPdfFromNode(toStripePdfUrl(url), args.out, ['pay.stripe.com'])];
  },
});

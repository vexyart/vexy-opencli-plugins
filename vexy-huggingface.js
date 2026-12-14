// this_file: vexy-huggingface.js
// Hugging Face invoices (lib/huggingface-billing.js). Read-only.
import { cli, Strategy } from '@jackwener/opencli/registry';
import { HUGGINGFACE, downloadHuggingFaceInvoice, listHuggingFaceInvoices } from './lib/huggingface-billing.js';

// Each invoice's number and date need one Stripe-hosted page visit.
const timeout = { name: 'timeout', type: 'int', default: 600, help: 'Command timeout in seconds' };
const shared = {
  site: 'vexy-huggingface', access: 'read', domain: HUGGINGFACE.host, strategy: Strategy.COOKIE,
  navigateBefore: false, defaultWindowMode: 'background',
};

cli({
  ...shared,
  name: 'invoices',
  description: 'List Hugging Face invoices (Stripe number, date, amount) across all pages',
  example: 'opencli --profile <profile> vexy-huggingface invoices -f yaml',
  args: [timeout],
  columns: ['number', 'date', 'amount', 'currency', 'status', 'pdf_url'],
  func: (page) => listHuggingFaceInvoices(page),
});

cli({
  ...shared,
  name: 'invoice-pdf',
  description: 'Save one listed Hugging Face invoice PDF',
  args: [
    { name: 'url', help: 'Listed Stripe invoice URL' },
    { name: 'number', help: 'Invoice number' },
    { name: 'out', required: true, help: 'Absolute destination PDF path' },
    timeout,
  ],
  columns: ['path', 'bytes', 'sha256'],
  func: (page, args) => downloadHuggingFaceInvoice(page, args),
});

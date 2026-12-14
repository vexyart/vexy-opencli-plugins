// this_file: vexy-mailchimp.js
// Mailchimp receipts from the account billing history (lib/mailchimp-billing.js). Read-only, list only.
import { cli, Strategy } from '@jackwener/opencli/registry';
import { MAILCHIMP, listMailchimpInvoices } from './lib/mailchimp-billing.js';

cli({
  site: 'vexy-mailchimp', access: 'read', domain: MAILCHIMP.host, strategy: Strategy.COOKIE,
  navigateBefore: false, defaultWindowMode: 'background',
  name: 'invoices',
  description: 'List Mailchimp receipts (number, date, amount, type)',
  example: 'opencli --profile <profile> vexy-mailchimp invoices -f yaml',
  columns: ['number', 'date', 'amount', 'currency', 'type', 'description'],
  func: (page) => listMailchimpInvoices(page),
});

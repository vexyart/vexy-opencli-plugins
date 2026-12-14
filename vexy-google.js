// this_file: vexy-google.js
// Google Cloud billing documents (lib/google-billing.js). Read-only listing.
import { cli, Strategy } from '@jackwener/opencli/registry';
import { GOOGLE_BILLING, listGoogleDocuments } from './lib/google-billing.js';

cli({
  site: 'vexy-google',
  name: 'invoices',
  description: 'List Google Cloud billing documents (issue date, type, amount) for every billing account',
  access: 'read',
  example: 'opencli --profile <profile> vexy-google invoices -f yaml',
  domain: GOOGLE_BILLING.host,
  strategy: Strategy.COOKIE,
  navigateBefore: false,
  defaultWindowMode: 'background',
  columns: ['billing_account', 'date', 'type', 'amount', 'currency'],
  // Rows carry number_missing: true (the document center shows no number).
  func: (page) => listGoogleDocuments(page),
});

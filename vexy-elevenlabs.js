// this_file: vexy-elevenlabs.js
// ElevenLabs invoices and credits (lib/elevenlabs-billing.js). Read-only.
import { cli, Strategy } from '@jackwener/opencli/registry';
import {
  ELEVENLABS, downloadElevenLabsInvoice, listElevenLabsInvoices, readElevenLabsBalance,
} from './lib/elevenlabs-billing.js';

const shared = {
  site: 'vexy-elevenlabs', access: 'read', domain: ELEVENLABS.host, strategy: Strategy.COOKIE,
  navigateBefore: false, defaultWindowMode: 'background',
};

cli({
  ...shared,
  name: 'invoices',
  description: 'List ElevenLabs workspace invoices (ID, date, amount, status)',
  example: 'opencli --profile <profile> vexy-elevenlabs invoices -f yaml',
  columns: ['number', 'date', 'amount', 'currency', 'status', 'pdf_url'],
  func: (page) => listElevenLabsInvoices(page),
});

cli({
  ...shared,
  name: 'invoice-pdf',
  description: 'Save one listed ElevenLabs invoice PDF',
  args: [
    { name: 'url', help: 'Listed Stripe invoice URL' },
    { name: 'number', help: 'Invoice ID' },
    { name: 'out', required: true, help: 'Absolute destination PDF path' },
  ],
  columns: ['path', 'bytes', 'sha256'],
  func: (page, args) => downloadElevenLabsInvoice(page, args),
});

cli({
  ...shared,
  name: 'credits',
  description: 'Read the remaining ElevenLabs credits and the plan quota',
  columns: ['balance', 'unit', 'quota'],
  func: (page) => readElevenLabsBalance(page),
});

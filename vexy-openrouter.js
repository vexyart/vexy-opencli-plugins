// this_file: vexy-openrouter.js
import { cli } from '@jackwener/opencli/registry';
import { readOpenRouterInvoices } from './lib/openrouter.js';
import { stripePortalCommands } from './lib/stripe-portal.js';

const CREDITS = 'https://openrouter.ai/settings/credits';

const commands = stripePortalCommands({
  name: 'vexy-openrouter',
  host: 'openrouter.ai',
  invoicesUrl: CREDITS,
  creditsUrl: CREDITS,
  balanceLabel: 'Total available',
  readInvoices: readOpenRouterInvoices,
});

for (const command of commands) cli(command);

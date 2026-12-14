// this_file: vexy-deepinfra.js
// Unverified billing route.
import { cli } from '@jackwener/opencli/registry';
import { genericBillingCommands } from './lib/generic-billing.js';

const commands = genericBillingCommands({
  site: 'vexy-deepinfra',
  startUrl: 'https://deepinfra.com/dash/billing',
  directPdfPath: /^\/dash\/billing\//,
  allowedHosts: ['deepinfra.com'],
});

for (const command of commands) cli(command);

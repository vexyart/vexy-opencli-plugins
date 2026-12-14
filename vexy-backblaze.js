// this_file: vexy-backblaze.js
// Unverified billing route.
import { cli } from '@jackwener/opencli/registry';
import { genericBillingCommands } from './lib/generic-billing.js';

const commands = genericBillingCommands({
  site: 'vexy-backblaze',
  startUrl: 'https://secure.backblaze.com/billing.htm',
  allowedHosts: ['secure.backblaze.com'],
});

for (const command of commands) cli(command);

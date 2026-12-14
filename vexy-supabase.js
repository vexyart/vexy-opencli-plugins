// this_file: vexy-supabase.js
// Unverified billing route.
import { cli } from '@jackwener/opencli/registry';
import { genericBillingCommands } from './lib/generic-billing.js';

const commands = genericBillingCommands({
  site: 'vexy-supabase',
  startUrl: 'https://supabase.com/dashboard/org/_/billing',
  directPdfPath: /^\/dashboard\/org\/[a-zA-Z0-9_-]+\/billing\//,
  allowedHosts: ['supabase.com'],
});

for (const command of commands) cli(command);

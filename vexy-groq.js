// this_file: vexy-groq.js
// Unverified billing route.
import { cli } from '@jackwener/opencli/registry';
import { genericBillingCommands } from './lib/generic-billing.js';

const commands = genericBillingCommands({
  site: 'vexy-groq',
  startUrl: 'https://console.groq.com/settings/billing',
  directPdfPath: /^\/settings\/billing\//,
  allowedHosts: ['console.groq.com'],
  loginSelectors: ['input[type="email"]'],
});

for (const command of commands) cli(command);

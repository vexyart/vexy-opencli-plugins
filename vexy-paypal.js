// this_file: vexy-paypal.js
import { cli } from '@jackwener/opencli/registry';
import { bankStatementCommands } from './bank/statement.js';

for (const command of bankStatementCommands({
  site: 'vexy-paypal',
  domain: 'paypal.com',
  entry: 'https://www.paypal.com/reports/dlog',
})) cli(command);

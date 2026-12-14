// this_file: vexy-wise.js
import { cli } from '@jackwener/opencli/registry';
import { bankStatementCommands } from './bank/statement.js';

for (const command of bankStatementCommands({
  site: 'vexy-wise',
  domain: 'wise.com',
  entry: 'https://wise.com/statement',
})) cli(command);

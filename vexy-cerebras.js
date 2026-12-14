// this_file: vexy-cerebras.js
// Cerebras Cloud invoices from Billing → Payment (lib/cerebras-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { CEREBRAS, listCerebrasInvoices } from "./lib/cerebras-billing.js";

cli({
	site: "vexy-cerebras",
	access: "read",
	domain: CEREBRAS.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description: "List Cerebras Cloud invoices (number, date, amount, status)",
	example: "opencli --profile <profile> vexy-cerebras invoices -f yaml",
	args: [
		{
			name: "timeout",
			type: "int",
			default: 900,
			help: "Command timeout in seconds (one dialog and one Stripe page per invoice)",
		},
	],
	columns: ["number", "date", "amount", "currency", "status"],
	func: (page) => listCerebrasInvoices(page),
});

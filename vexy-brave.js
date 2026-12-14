// this_file: vexy-brave.js
// Brave Search API invoices from the dashboard Invoices page (lib/brave-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { BRAVE, listBraveInvoices } from "./lib/brave-billing.js";

cli({
	site: "vexy-brave",
	access: "read",
	domain: BRAVE.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List Brave Search API invoices (number, date, amount, type, status)",
	example: "opencli --profile <profile> vexy-brave invoices -f yaml",
	args: [
		{
			name: "timeout",
			type: "int",
			default: 900,
			help: "Command timeout in seconds (one Stripe page per invoice)",
		},
	],
	columns: ["number", "date", "amount", "currency", "type", "status"],
	func: (page) => listBraveInvoices(page),
});

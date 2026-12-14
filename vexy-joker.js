// this_file: vexy-joker.js
// Joker.com top-up invoices from the order history API (lib/joker-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	DEFAULT_MONTHS,
	JOKER,
	listJokerInvoices,
} from "./lib/joker-billing.js";

cli({
	site: "vexy-joker",
	access: "read",
	domain: JOKER.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List Joker.com account top-up invoices of the recent months (number, date, amount, PDF link)",
	example:
		"opencli --profile <profile> vexy-joker invoices --months 12 -f yaml",
	args: [
		{
			name: "months",
			type: "int",
			default: DEFAULT_MONTHS,
			help: "Months to read, counting back from this one",
		},
		{
			name: "timeout",
			type: "int",
			default: 300,
			help: "Command timeout in seconds (one API page per 20 orders, one header read per invoice)",
		},
	],
	columns: [
		"number",
		"date",
		"amount",
		"currency",
		"order",
		"pdf_url",
		"number_missing",
	],
	func: (page, args) => listJokerInvoices(page, args),
});

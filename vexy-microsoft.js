// this_file: vexy-microsoft.js
// Microsoft 365 invoices from the admin center billing (lib/microsoft-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	DEFAULT_MONTHS,
	MICROSOFT,
	listMicrosoftInvoices,
} from "./lib/microsoft-billing.js";

cli({
	site: "vexy-microsoft",
	access: "read",
	domain: MICROSOFT.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List Microsoft 365 invoices of the recent months (number, date, amount, status)",
	example:
		"opencli --profile <profile> vexy-microsoft invoices --months 12 -f yaml",
	args: [
		{
			name: "months",
			type: "int",
			default: DEFAULT_MONTHS,
			help: "Months to read, counting back from this one",
		},
	],
	columns: ["number", "date", "amount", "currency", "status", "type"],
	func: (page, args) => listMicrosoftInvoices(page, args),
});

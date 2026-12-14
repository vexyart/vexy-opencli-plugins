// this_file: vexy-freshworks.js
// Freshworks invoices from the organisation admin's billing API (lib/freshworks-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { listFreshworksInvoices } from "./lib/freshworks-billing.js";

cli({
	site: "vexy-freshworks",
	access: "read",
	domain: "freshworks.com",
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List the invoices of every subscription of a Freshworks organisation (number, dates, amount, status)",
	example:
		"opencli --profile <profile> vexy-freshworks invoices --host <org>.freshworks.com -f yaml",
	args: [
		{
			name: "host",
			required: true,
			help: "Organisation admin host (<org>.freshworks.com) from the installation registry",
		},
	],
	columns: [
		"number",
		"date",
		"due_date",
		"amount",
		"amount_due",
		"currency",
		"status",
	],
	func: (page, args = {}) => listFreshworksInvoices(page, args.host),
});

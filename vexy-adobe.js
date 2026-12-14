// this_file: vexy-adobe.js
// Adobe team invoices from the Admin Console's own invoice API (lib/adobe-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { ADOBE, listAdobeInvoices } from "./lib/adobe-billing.js";

cli({
	site: "vexy-adobe",
	access: "read",
	domain: ADOBE.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List Adobe Admin Console invoices of the open organisation (id, date, gross and net amount, period, PDF link)",
	example: "opencli --profile <profile> vexy-adobe invoices -f yaml",
	columns: [
		"number",
		"date",
		"amount",
		"net",
		"currency",
		"status",
		"type",
		"period_start",
		"period_end",
		"pdf_url",
		"number_missing",
	],
	func: (page) => listAdobeInvoices(page),
});

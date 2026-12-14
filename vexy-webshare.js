// this_file: vexy-webshare.js
// Webshare payment transactions from the dashboard API (lib/webshare-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { WEBSHARE, listWebshareInvoices } from "./lib/webshare-billing.js";

cli({
	site: "vexy-webshare",
	access: "read",
	domain: WEBSHARE.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List Webshare payment transactions (transaction id, date, amount, status, plan)",
	example: "opencli --profile <profile> vexy-webshare invoices -f yaml",
	columns: [
		"number",
		"date",
		"amount",
		"currency",
		"status",
		"reason",
		"number_missing",
	],
	func: (page) => listWebshareInvoices(page),
});

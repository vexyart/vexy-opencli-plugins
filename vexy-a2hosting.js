// this_file: vexy-a2hosting.js
// hosting.com (formerly A2 Hosting) invoices from the client area (lib/hosting-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { HOSTING, listHostingInvoices } from "./lib/hosting-billing.js";

cli({
	site: "vexy-a2hosting",
	access: "read",
	domain: HOSTING.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List hosting.com (A2 Hosting) invoices (number, date, total, remaining, status, products)",
	example: "opencli --profile <profile> vexy-a2hosting invoices -f yaml",
	columns: [
		"number",
		"date",
		"amount",
		"currency",
		"remaining",
		"status",
		"products",
	],
	func: (page) => listHostingInvoices(page),
});

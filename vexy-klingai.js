// this_file: vexy-klingai.js
// Kling orders from the membership "Payments & Purchases" tab (lib/kling-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { KLING, listKlingOrders } from "./lib/kling-billing.js";

cli({
	site: "vexy-klingai",
	access: "read",
	domain: KLING.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List Kling orders (purchase code, date, price, tax, channel, invoice state); never issues an invoice",
	example: "opencli --profile <profile> vexy-klingai invoices -f yaml",
	columns: [
		"number",
		"date",
		"amount",
		"tax",
		"currency",
		"product",
		"via",
		"invoice",
		"number_missing",
	],
	func: (page) => listKlingOrders(page),
});

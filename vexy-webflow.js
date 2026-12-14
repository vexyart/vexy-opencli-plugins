// this_file: vexy-webflow.js
// Webflow invoices of every workspace (lib/webflow-billing.js). Read-only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	WEBFLOW,
	downloadWebflowInvoice,
	listWebflowInvoices,
} from "./lib/webflow-billing.js";

const shared = {
	site: "vexy-webflow",
	access: "read",
	domain: WEBFLOW.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};

cli({
	...shared,
	name: "invoices",
	description:
		"List Webflow invoices of every workspace (number, date, total, workspace)",
	example: "opencli --profile <profile> vexy-webflow invoices -f yaml",
	columns: [
		"number",
		"date",
		"amount",
		"currency",
		"status",
		"workspace",
		"number_missing",
		"pdf_url",
	],
	func: (page) => listWebflowInvoices(page),
});

cli({
	...shared,
	name: "invoice-pdf",
	description: "Save one listed Webflow invoice PDF",
	args: [
		{ name: "url", help: "Listed Stripe PDF URL" },
		{ name: "number", help: "Invoice number" },
		{ name: "out", required: true, help: "Absolute destination PDF path" },
	],
	columns: ["path", "bytes", "sha256"],
	func: (page, args) => downloadWebflowInvoice(page, args),
});

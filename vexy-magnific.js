// this_file: vexy-magnific.js
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	DOMAIN,
	BILLING,
	SITE,
	magnificCredits,
	magnificInvoicePdf,
	magnificInvoices,
} from "./lib/magnific.js";

const COMMAND = {
	site: SITE,
	access: "read",
	domain: DOMAIN,
	strategy: Strategy.COOKIE,
	defaultWindowMode: "background",
	navigateBefore: BILLING,
};

cli({
	...COMMAND,
	name: "invoices",
	description:
		"List Magnific subscription invoices; status is optional when absent",
	args: [],
	columns: ["number", "date", "amount", "currency", "status", "pdf_url"],
	func: magnificInvoices,
});
cli({
	...COMMAND,
	name: "invoice-pdf",
	description:
		"Download one Magnific invoice PDF from the same-origin billing endpoint",
	args: [
		{ name: "url", type: "string" },
		{ name: "number", type: "string" },
		{ name: "out", type: "string", required: true },
	],
	columns: ["path", "bytes", "sha256"],
	func: magnificInvoicePdf,
});
cli({
	...COMMAND,
	name: "credits",
	description:
		"Read Magnific subscription and available credits; all columns are optional when absent",
	args: [],
	columns: [
		"balance",
		"currency",
		"plan",
		"renews_on",
		"price",
		"price_currency",
	],
	func: magnificCredits,
});

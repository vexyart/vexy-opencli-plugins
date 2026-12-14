// this_file: vexy-fal.js
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	DOMAIN,
	INVOICES,
	CREDITS,
	SITE,
	falCredits,
	falInvoicePdf,
	falInvoices,
} from "./lib/fal.js";

const COMMAND = {
	site: SITE,
	access: "read",
	domain: DOMAIN,
	strategy: Strategy.COOKIE,
	defaultWindowMode: "background",
};

cli({
	...COMMAND,
	name: "invoices",
	navigateBefore: INVOICES,
	description:
		"List Fal invoices; status is optional and number_missing marks rows without a visible invoice number",
	args: [],
	columns: [
		"number",
		"number_missing",
		"date",
		"amount",
		"currency",
		"status",
		"pdf_url",
	],
	func: falInvoices,
});
cli({
	...COMMAND,
	name: "invoice-pdf",
	navigateBefore: INVOICES,
	description: "Download one Fal invoice PDF from the Orb invoice page",
	args: [
		{ name: "url", type: "string" },
		{ name: "number", type: "string" },
		{ name: "out", type: "string", required: true },
	],
	columns: ["path", "bytes", "sha256"],
	func: falInvoicePdf,
});
cli({
	...COMMAND,
	name: "credits",
	navigateBefore: CREDITS,
	description:
		"Read the Fal current balance; plan and renewal are optional and omitted when absent",
	args: [],
	columns: ["balance", "currency", "plan", "renews_on"],
	func: falCredits,
});

// this_file: vexy-midjourney.js
import "./lib/midjourney-styles.js";
import "./lib/midjourney-metadata.js";
// Midjourney invoices through its Stripe customer portal (lib/midjourney-billing.js). Read-only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	MIDJOURNEY,
	downloadMidjourneyInvoice,
	listMidjourneyInvoices,
} from "./lib/midjourney-billing.js";

// Each invoice's date needs one hosted-page visit, which outlasts the 60 s default.
const timeout = {
	name: "timeout",
	type: "int",
	default: 600,
	help: "Command timeout in seconds",
};

const shared = {
	site: "vexy-midjourney",
	access: "read",
	domain: MIDJOURNEY.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};

cli({
	...shared,
	name: "invoices",
	description:
		"List Midjourney invoices (number, payment date, amount) from its billing portal",
	example: "opencli --profile <profile> vexy-midjourney invoices -f yaml",
	args: [timeout],
	columns: ["number", "date", "amount", "currency", "status", "pdf_url"],
	func: (page) => listMidjourneyInvoices(page),
});

cli({
	...shared,
	name: "invoice-pdf",
	description: "Save one listed Midjourney invoice PDF",
	args: [
		{ name: "url", help: "Listed Stripe invoice URL" },
		{ name: "number", help: "Invoice number" },
		{ name: "out", required: true, help: "Absolute destination PDF path" },
		timeout,
	],
	columns: ["path", "bytes", "sha256"],
	func: (page, args) => downloadMidjourneyInvoice(page, args),
});

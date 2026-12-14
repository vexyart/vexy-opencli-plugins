// this_file: vexy-ionos.js
// IONOS invoices (lib/ionos-billing.js). Read-only: list and save listed PDFs.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	IONOS,
	downloadIonosInvoice,
	listIonosInvoices,
} from "./lib/ionos-billing.js";

const shared = {
	site: "vexy-ionos",
	access: "read",
	domain: IONOS.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};

cli({
	...shared,
	name: "invoices",
	description:
		"List IONOS invoices (number, date, total, service) across all pages",
	example: "opencli --profile <profile> vexy-ionos invoices -f yaml",
	columns: [
		"number",
		"date",
		"amount",
		"currency",
		"status",
		"service",
		"pdf_url",
	],
	func: (page) => listIonosInvoices(page),
});

cli({
	...shared,
	name: "invoice-pdf",
	description: "Save one listed IONOS invoice PDF",
	args: [
		{ name: "url", help: "Listed invoice download URL" },
		{ name: "number", help: "Invoice number" },
		{ name: "out", required: true, help: "Absolute destination PDF path" },
	],
	columns: ["path", "bytes", "sha256"],
	func: (page, args) => downloadIonosInvoice(page, args),
});

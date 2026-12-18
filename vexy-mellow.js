// this_file: vexy-mellow.js
// Mellow (my.mellow.io) documents and tasks for a client company account:
// invoices, reports and acceptance certificates (lib/mellow.js). Read-only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	downloadMellowDocument,
	listMellowDocuments,
	listMellowTasks,
	MELLOW,
} from "./lib/mellow.js";

const shared = {
	site: "vexy-mellow",
	access: "read",
	domain: MELLOW.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};
const source = {
	name: "source",
	default: "auto",
	choices: ["auto", "api", "dom"],
	help: "auto (page JSON, then tables), api or dom",
};
const tab = {
	name: "tab",
	default: "reports",
	help: "Documents page tab (the part after #), e.g. reports",
};

cli({
	...shared,
	name: "invoices",
	description:
		"List Mellow documents: invoices, reports and acceptance certificates (number, date, type, amount)",
	example: "opencli --profile <profile> vexy-mellow invoices -f json",
	args: [tab, source],
	columns: [
		"number",
		"date",
		"type",
		"title",
		"amount",
		"currency",
		"status",
		"pdf_url",
		"source",
	],
	func: (page, args) => listMellowDocuments(page, args),
});

cli({
	...shared,
	name: "tasks",
	description: "List Mellow tasks (id, title, status, amount, date)",
	example: "opencli --profile <profile> vexy-mellow tasks -f json",
	args: [source],
	columns: ["id", "title", "status", "amount", "currency", "date", "source"],
	func: (page, args) => listMellowTasks(page, args),
});

cli({
	...shared,
	name: "invoice-pdf",
	description:
		"Save one listed Mellow document (invoice, report or certificate) as a PDF",
	example:
		"opencli --profile <profile> vexy-mellow invoice-pdf --number DEMO-1 --out /abs/path/DEMO-1.pdf",
	args: [
		{ name: "url", help: "Listed download URL" },
		{ name: "number", help: "Listed document number" },
		{ name: "out", required: true, help: "Absolute destination PDF path" },
		tab,
		source,
	],
	columns: ["path", "bytes", "sha256"],
	func: (page, args) => downloadMellowDocument(page, args),
});

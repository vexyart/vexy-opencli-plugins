// this_file: vexy-cloudinary.js
// Cloudinary invoices and receipts from the console billing history (lib/cloudinary-billing.js). Read-only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	CLOUDINARY,
	downloadCloudinaryDocument,
	listCloudinaryDocuments,
} from "./lib/cloudinary-billing.js";

const shared = {
	site: "vexy-cloudinary",
	access: "read",
	domain: CLOUDINARY.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};

cli({
	...shared,
	name: "invoices",
	description:
		"List Cloudinary invoices and payment receipts (number, date, amount, type)",
	example: "opencli --profile <profile> vexy-cloudinary invoices -f yaml",
	columns: [
		"number",
		"date",
		"amount",
		"currency",
		"type",
		"status",
		"pdf_url",
	],
	func: (page) => listCloudinaryDocuments(page),
});

cli({
	...shared,
	name: "invoice-pdf",
	description: "Save one listed Cloudinary invoice or receipt",
	args: [
		{ name: "url", help: "Listed download URL" },
		{ name: "number", help: "Document number (INVIL-… or CPIL-…)" },
		{ name: "out", required: true, help: "Absolute destination PDF path" },
	],
	columns: ["path", "bytes", "sha256"],
	func: (page, args) => downloadCloudinaryDocument(page, args),
});

// this_file: vexy-klingai.js
// Kling orders from the membership "Payments & Purchases" tab (lib/kling-billing.js). Read-only:
// lists orders and saves the PDF of an invoice already issued; never issues one.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	downloadKlingInvoice,
	KLING,
	listKlingOrders,
} from "./lib/kling-billing.js";

const shared = {
	site: "vexy-klingai",
	access: "read",
	domain: KLING.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};

cli({
	...shared,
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

cli({
	...shared,
	name: "invoice-pdf",
	description:
		"Save the PDF of one order whose invoice is already issued; never issues an invoice",
	example:
		"opencli --profile <profile> vexy-klingai invoice-pdf --number <purchase-code> --out /abs/path.pdf",
	args: [
		{ name: "number", required: true, help: "Purchase code from `invoices`" },
		{ name: "out", required: true, help: "Absolute destination PDF path" },
	],
	columns: ["path", "bytes", "sha256"],
	func: (page, args) => downloadKlingInvoice(page, args),
});

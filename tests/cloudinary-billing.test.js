// this_file: tests/cloudinary-billing.test.js
// Cloudinary billing history through a fake page. Synthetic names, dates and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectCloudinary, readCloudinaryDocuments } = await import(
	"../lib/cloudinary-billing.js"
);
await import("../vexy-cloudinary.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-cloudinary/invoices");
const pdf = definitions.get("vexy-cloudinary/invoice-pdf");
const doc = (name, extra = {}) => ({
	name,
	date: "2099-01-02T03:04:05",
	amount: 12.5,
	status: "Paid",
	link: "https://res.cloudinary.com/x/view",
	linkDownload: `https://res.cloudinary.com/x/image/upload/fl_attachment/${name.split(" ")[1]}.pdf`,
	...extra,
});
const fakePage = (result) => ({
	async goto() {},
	async evaluate() {
		return result;
	},
});

test("invoices and receipts become typed, dated rows", async () => {
	const rows = await list.func(
		fakePage({
			documents: [
				doc("Invoice INVEX-1"),
				doc("Receipt RCEX-2", { status: "" }),
			],
		}),
		{},
	);
	expect(rows).toEqual([
		{
			number: "INVEX-1",
			date: "2099-01-02",
			amount: 12.5,
			currency: "USD",
			type: "invoice",
			status: "Paid",
			pdf_url:
				"https://res.cloudinary.com/x/image/upload/fl_attachment/INVEX-1.pdf",
		},
		{
			number: "RCEX-2",
			date: "2099-01-02",
			amount: 12.5,
			currency: "USD",
			type: "receipt",
			status: "",
			pdf_url:
				"https://res.cloudinary.com/x/image/upload/fl_attachment/RCEX-2.pdf",
		},
	]);
});

test("a history of exactly the possible cap warns that older documents may be missing", async () => {
	const warn = console.warn;
	const warnings = [];
	console.warn = (message) => warnings.push(message);
	try {
		const documents = Array.from({ length: 30 }, (_, i) =>
			doc(`Invoice INVEX-${i + 1}`),
		);
		expect(await list.func(fakePage({ documents }), {})).toHaveLength(30);
		expect(warnings).toEqual([
			"Cloudinary returned 30 documents, possibly its cap; older documents may be missing.",
		]);
	} finally {
		console.warn = warn;
	}
});

test("signed out, errors, empty history and malformed entries fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://console.cloudinary.com/settings/billing",
	});
	await expect(
		list.func(fakePage({ error: "answered 500" }), {}),
	).rejects.toThrow("answered 500");
	await expect(list.func(fakePage({ documents: [] }), {})).rejects.toThrow();
	expect(() => projectCloudinary(doc("Credit note X"))).toThrow("lacks");
	expect(() =>
		projectCloudinary(
			doc("Invoice INVEX-1", { linkDownload: "https://evil.example/a.pdf" }),
		),
	).toThrow("lacks");
	expect(() =>
		projectCloudinary(doc("Invoice INVEX-1", { amount: "12" })),
	).toThrow("lacks");
});

test("the browser reader refuses a foreign page and maps 401 to sign-in", async () => {
	globalThis.location = { host: "evil.example" };
	try {
		expect(await readCloudinaryDocuments("https://gw.example/x")).toEqual({
			auth: true,
		});
		globalThis.location = { host: "console.cloudinary.com" };
		globalThis.fetch = async () => ({ ok: false, status: 401 });
		expect(await readCloudinaryDocuments("https://gw.example/x")).toEqual({
			auth: true,
		});
	} finally {
		delete globalThis.location;
		globalThis.fetch = realFetch;
	}
});

test("invoice-pdf refuses an unlisted document; every command is a read", async () => {
	await expect(
		pdf.func(fakePage({ documents: [doc("Invoice INVEX-1")] }), {
			number: "X-9",
			out: "/tmp/never.pdf",
		}),
	).rejects.toThrow("not in the Cloudinary");
	for (const command of [list, pdf]) expect(command.access).toBe("read");
});

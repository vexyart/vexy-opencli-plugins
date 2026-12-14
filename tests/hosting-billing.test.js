// this_file: tests/hosting-billing.test.js
// hosting.com invoices through a fake page. Synthetic numbers and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectHostingRow } = await import("../lib/hosting-billing.js");
await import("../vexy-a2hosting.js");
const list = definitions.get("vexy-a2hosting/invoices");
const row = (n, extra = {}) => ({
	number: `A-INV-00${n}`,
	products: "Max",
	issued: `1${n} August 2099 at 10:22`,
	total: "$120.00",
	remaining: "$0.00",
	status: "Paid",
	...extra,
});
const fakePage = (...states) => ({
	async goto() {},
	async wait() {},
	async evaluate() {
		return states.length > 1 ? states.shift() : states[0];
	},
});

test("table rows become dated invoices, newest first, after the table loads", async () => {
	const rows = await list.func(
		fakePage({ pending: true }, { rows: [row(1), row(2)], pager: false }),
		{},
	);
	expect(rows).toEqual([
		{
			number: "A-INV-002",
			date: "2099-08-12",
			amount: 120,
			currency: "USD",
			remaining: 0,
			status: "Paid",
			products: "Max",
		},
		{
			number: "A-INV-001",
			date: "2099-08-11",
			amount: 120,
			currency: "USD",
			remaining: 0,
			status: "Paid",
			products: "Max",
		},
	]);
});

test('a brief "no invoices" state before the table is not taken as empty', async () => {
	const rows = await list.func(
		fakePage(
			{ empty: true },
			{ empty: true },
			{ rows: [row(1)], pager: false },
		),
		{},
	);
	expect(rows.map((r) => r.number)).toEqual(["A-INV-001"]);
});

test("sign-in, a pager, repeated numbers, malformed rows and a table that never loads fail loudly", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://my.hosting.com/billing/invoices",
	});
	await expect(
		list.func(fakePage({ rows: [row(1)], pager: true }), {}),
	).rejects.toThrow("more pages");
	await expect(
		list.func(fakePage({ rows: [row(1), row(1)], pager: false }), {}),
	).rejects.toThrow("share an invoice number");
	await expect(list.func(fakePage({ pending: true }), {})).rejects.toThrow(
		"did not load",
	);
	await expect(list.func(fakePage({ empty: true }), {})).rejects.toThrow(
		"vexy-a2hosting invoices",
	);
	await expect(
		list.func(
			fakePage({ error: "The hosting.com invoice table changed its columns." }),
			{},
		),
	).rejects.toThrow("changed its columns");
	expect(() => projectHostingRow(row(1, { remaining: "€0.00" }))).toThrow(
		"lacks",
	);
	expect(() => projectHostingRow(row(1, { number: "Invoice" }))).toThrow(
		"lacks",
	);
	expect(() => projectHostingRow(row(1, { issued: "soon" }))).toThrow("lacks");
	expect(() => projectHostingRow(row(1, { total: "n/a" }))).toThrow("lacks");
});

test("the command is a read", () => expect(list.access).toBe("read"));

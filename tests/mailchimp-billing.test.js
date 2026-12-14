// this_file: tests/mailchimp-billing.test.js
// Mailchimp billing history through a fake page. Synthetic ids, numbers and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { mailchimpDate, projectMailchimp, readMailchimpHistory } = await import(
	"../lib/mailchimp-billing.js"
);
await import("../vexy-mailchimp.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-mailchimp/invoices");
const item = (n, extra = {}) => ({
	id: n,
	number: `MC0000${n}`,
	date: "Fri, Jan 02, 2099 03:04 AM",
	price: "$1,234.50",
	type: "Tax Invoice",
	description: "Monthly plan",
	...extra,
});
const fakePage = (result) => ({
	async goto() {},
	async evaluate() {
		return result;
	},
});

test("receipts become dated rows, de-duplicated and newest first", async () => {
	const rows = await list.func(
		fakePage({
			items: [
				item(1),
				item(1),
				item(2, { date: "Sun, Feb 01, 2099 10:00 PM" }),
			],
		}),
		{},
	);
	expect(rows).toEqual([
		{
			number: "MC00002",
			date: "2099-02-01",
			amount: 1234.5,
			currency: "USD",
			type: "Tax Invoice",
			description: "Monthly plan",
		},
		{
			number: "MC00001",
			date: "2099-01-02",
			amount: 1234.5,
			currency: "USD",
			type: "Tax Invoice",
			description: "Monthly plan",
		},
	]);
});

test("dates parse only the printed month-day-year form", () => {
	expect(mailchimpDate("Dec 9, 2099 1:00 PM")).toBe("2099-12-09");
	for (const bad of [
		"",
		"2099-12-09",
		"Foo 01, 2099",
		"Dec 32, 2099",
		"Feb 30, 2099",
	])
		expect(mailchimpDate(bad)).toBe("");
});

test("sign-in, errors, empty history and malformed receipts fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: `Please sign in at https://admin.mailchimp.com/account/billing-history/`,
	});
	await expect(
		list.func(
			fakePage({ error: "The Mailchimp billing list answered 500." }),
			{},
		),
	).rejects.toThrow("answered 500");
	await expect(list.func(fakePage({ items: [] }), {})).rejects.toThrow();
	expect(() => projectMailchimp(item(1, { number: "" }))).toThrow("lacks");
	expect(() => projectMailchimp(item(1, { price: "n/a" }))).toThrow("lacks");
	await expect(
		list.func(
			fakePage({
				items: [item(1, { id: undefined }), item(2, { id: undefined })],
			}),
			{},
		),
	).rejects.toThrow("no order id");
});

test("the browser reader pages until the total is reached and refuses other hosts", async () => {
	const calls = [];
	const page = (n) =>
		`/account/billing/history/lazy?page=${n}&per_page=1&sort_by=date&sort_order=desc`;
	const routes = {
		[page(1)]: {
			receipts: [{ orderId: 1, userOrderId: "MC1" }],
			pagination: { total: 2 },
		},
		[page(2)]: {
			receipts: [{ orderId: 2, userOrderId: "MC2" }],
			pagination: { total: 2 },
		},
	};
	globalThis.location = { host: "us99.admin.mailchimp.com" };
	globalThis.fetch = async (path) => {
		calls.push(path);
		return {
			ok: path in routes,
			status: path in routes ? 200 : 404,
			json: async () => routes[path],
		};
	};
	try {
		expect(
			(await readMailchimpHistory(1, 5)).items.map((row) => row.number),
		).toEqual(["MC1", "MC2"]);
		expect(calls).toEqual([page(1), page(2)]);
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({ receipts: [{ orderId: 1 }], pagination: {} }),
		});
		expect(await readMailchimpHistory(1, 5)).toEqual({
			error: "The Mailchimp billing list changed its shape.",
		});
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({ receipts: "x" }),
		});
		expect(await readMailchimpHistory(1, 5)).toEqual({
			error: "The Mailchimp billing list changed its shape.",
		});
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => {
				throw new SyntaxError("html");
			},
		});
		expect(await readMailchimpHistory(1, 5)).toEqual({ auth: true });
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				receipts: [{ orderId: 3 }],
				pagination: { total: 99 },
			}),
		});
		expect(await readMailchimpHistory(1, 2)).toEqual({
			error: "The Mailchimp billing history did not end.",
		});
		globalThis.location = { host: "login.mailchimp.com" };
		expect(await readMailchimpHistory(1, 5)).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		globalThis.fetch = realFetch;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

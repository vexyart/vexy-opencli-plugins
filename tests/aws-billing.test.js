// this_file: tests/aws-billing.test.js
// AWS console invoice route through a fake page. Synthetic ids and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { monthsBack, projectAws, readAwsInvoices } = await import(
	"../lib/aws-billing.js"
);
await import("../vexy-aws.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-aws/invoices");
const invoice = (id, extra = {}) => ({
	id,
	type: "Invoice",
	status: "Paid",
	created: 4070908800000,
	amount: 12.34,
	currency: "USD",
	marketplace: false,
	...extra,
});
const fakePage = (result) => ({
	visited: [],
	async goto(url) {
		this.visited.push(url);
	},
	async evaluate() {
		return result;
	},
});

test("months count back across a year boundary", () => {
	expect(monthsBack("2099-02-10", 3)).toEqual([
		{ year: 2099, month: 2 },
		{ year: 2099, month: 1 },
		{ year: 2098, month: 12 },
	]);
});

test("invoices become dated rows, de-duplicated and newest first", async () => {
	const page = fakePage({
		host: "us-east-1.console.aws.amazon.com",
		invoices: [
			invoice("EX-1"),
			invoice("EX-1"),
			invoice("EX-2", { created: 4102444800000 }),
		],
	});
	const rows = await list.func(page, { months: 2 });
	expect(rows.map((row) => [row.number, row.date])).toEqual([
		["EX-2", "2100-01-01"],
		["EX-1", "2099-01-01"],
	]);
	expect(rows[1]).toEqual({
		number: "EX-1",
		date: "2099-01-01",
		amount: 12.34,
		currency: "USD",
		status: "Paid",
		type: "Invoice",
		marketplace: false,
	});
	expect(page.visited).toEqual([
		"https://console.aws.amazon.com/billing/home#/bills",
	]);
});

test("sign-in, foreign hosts, route errors, empty lists and bad months fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://console.aws.amazon.com/billing/home#/bills",
	});
	await expect(
		list.func(
			fakePage({ host: "evil.example", invoices: [invoice("EX-1")] }),
			{},
		),
	).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
	await expect(
		list.func(fakePage({ error: "answered 500" }), {}),
	).rejects.toThrow("answered 500");
	await expect(
		list.func(fakePage({ host: "console.aws.amazon.com", invoices: [] }), {}),
	).rejects.toThrow();
	await expect(list.func(fakePage({}), { months: 0 })).rejects.toThrow(
		"--months",
	);
	expect(() => projectAws(invoice("EX-1", { amount: undefined }))).toThrow(
		"lacks",
	);
	expect(() => projectAws(invoice("EX-1", { created: 4070908800 }))).toThrow(
		"lacks",
	);
});

test("the browser reader collects every entity of every month", async () => {
	const calls = [];
	globalThis.location = { host: "us-east-1.console.aws.amazon.com" };
	globalThis.fetch = async (path) => {
		calls.push(path);
		return {
			ok: true,
			status: 200,
			json: async () => ({
				invoicesByEntityList: [
					{
						isAWSMarketplace: false,
						invoicesList: [
							{
								id: `A-${calls.length}`,
								creationDate: 1,
								amount: {
									currencyPaymentAmount: { amount: 1, currencyCode: "USD" },
								},
							},
						],
					},
					{ isAWSMarketplace: true, invoicesList: [] },
				],
			}),
		};
	};
	try {
		const result = await readAwsInvoices([
			{ year: 2099, month: 1 },
			{ year: 2098, month: 12 },
		]);
		expect(calls).toEqual([
			"/billing/rest/v1.0/bill/invoice/list?year=2099&month=1",
			"/billing/rest/v1.0/bill/invoice/list?year=2098&month=12",
		]);
		expect(result.invoices.map((row) => row.id)).toEqual(["A-1", "A-2"]);
		globalThis.fetch = async () => ({ ok: false, status: 403 });
		expect(await readAwsInvoices([{ year: 2099, month: 1 }])).toEqual({
			auth: true,
		});
	} finally {
		delete globalThis.location;
		globalThis.fetch = realFetch;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

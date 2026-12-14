// this_file: tests/microsoft-billing.test.js
// Microsoft 365 invoices through a fake page. Synthetic ids, numbers and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { invoiceWindow, projectMicrosoft, readMicrosoftInvoices } = await import(
	"../lib/microsoft-billing.js"
);
await import("../vexy-microsoft.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-microsoft/invoices");
const item = (n, extra = {}) => ({
	number: `G00${n}`,
	date: "2099-01-02T00:00:00.0000000Z",
	amount: 12.3,
	currency: "eur",
	status: "Paid",
	type: "Invoice",
	...extra,
});
const fakePage = (result) => ({
	async goto() {},
	async wait() {},
	async evaluate() {
		return result;
	},
});

test("invoices become dated rows, de-duplicated and newest first", async () => {
	const rows = await list.func(
		fakePage({
			items: [item(1), item(1), item(2, { date: "2099-02-01T00:00:00Z" })],
		}),
		{},
	);
	expect(rows).toEqual([
		{
			number: "G002",
			date: "2099-02-01",
			amount: 12.3,
			currency: "EUR",
			status: "Paid",
			type: "Invoice",
		},
		{
			number: "G001",
			date: "2099-01-02",
			amount: 12.3,
			currency: "EUR",
			status: "Paid",
			type: "Invoice",
		},
	]);
});

test("the window starts on the first of the earliest month and ends the day after today", () => {
	expect(invoiceWindow("2099-03-31", 1)).toEqual({
		start: "2099-03-01",
		end: "2099-04-01",
	});
	expect(invoiceWindow("2099-03-15", 24)).toEqual({
		start: "2097-04-01",
		end: "2099-03-16",
	});
});

test("bad months, sign-in, errors, empty lists and malformed invoices fail with typed errors", async () => {
	for (const months of [0, 121, 1.5])
		await expect(
			list.func(fakePage({ items: [item(1)] }), { months }),
		).rejects.toThrow("--months");
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://admin.cloud.microsoft/#/billoverview/invoice-list",
	});
	await expect(
		list.func(
			fakePage({ error: "The Microsoft billing API answered 500." }),
			{},
		),
	).rejects.toThrow("answered 500");
	await expect(list.func(fakePage({ items: [] }), {})).rejects.toThrow();
	expect(() => projectMicrosoft(item(1, { number: "" }))).toThrow("lacks");
	expect(() => projectMicrosoft(item(1, { amount: undefined }))).toThrow(
		"lacks",
	);
});

test("the browser reader walks accounts and nextLink pages through the proxy only", async () => {
	const calls = [];
	const base = "/fd/arm/providers/Microsoft.Billing/billingAccounts";
	const first = `${base}/a%3Ab/invoices?api-version=v&periodStartDate=2099-01-01&periodEndDate=2099-02-01`;
	const invoice = (name) => ({
		name,
		properties: {
			invoiceDate: "2099-01-05T00:00:00Z",
			totalAmount: { value: 1, currency: "EUR" },
			status: "Paid",
		},
	});
	const routes = {
		[`${base}/?api-version=v`]: { value: [{ name: "a:b" }] },
		[first]: {
			value: [invoice("G1")],
			nextLink: "https://management.azure.com/providers/x/invoices?skip=1",
		},
		"/fd/arm/providers/x/invoices?skip=1": { value: [invoice("G2")] },
	};
	globalThis.location = { host: "admin.cloud.microsoft" };
	globalThis.fetch = async (path) => {
		calls.push(path);
		return {
			ok: path in routes,
			status: path in routes ? 200 : 404,
			json: async () => routes[path],
		};
	};
	const window = { start: "2099-01-01", end: "2099-02-01" };
	try {
		expect(
			(await readMicrosoftInvoices(window, 5, "api-version=v")).items.map(
				(row) => row.number,
			),
		).toEqual(["G1", "G2"]);
		for (const link of [
			"https://evil.example/x",
			"/relative/next",
			"http://management.azure.com/x",
		]) {
			routes[first].nextLink = link;
			expect(await readMicrosoftInvoices(window, 5, "api-version=v")).toEqual({
				error: "The Microsoft invoice list pointed outside the billing API.",
			});
		}
		routes[first].nextLink =
			"https://management.azure.com/providers/x/invoices?skip=1";
		routes["/fd/arm/providers/x/invoices?skip=1"] = {
			value: [invoice("G2")],
			nextLink: "https://management.azure.com/providers/x/invoices?skip=1",
		};
		expect(await readMicrosoftInvoices(window, 3, "api-version=v")).toEqual({
			error: "The Microsoft invoice list did not end.",
		});
		routes[`${base}/?api-version=v`].nextLink =
			"https://management.azure.com/next";
		expect(await readMicrosoftInvoices(window, 5, "api-version=v")).toEqual({
			error: "More Microsoft billing accounts than one page; not read.",
		});
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({ value: "x" }),
		});
		expect(await readMicrosoftInvoices(window, 5, "api-version=v")).toEqual({
			error: "The Microsoft billing API changed its shape.",
		});
		globalThis.fetch = async () => ({ ok: false, status: 401 });
		expect(await readMicrosoftInvoices(window, 5, "api-version=v")).toEqual({
			auth: true,
		});
		globalThis.location = { host: "login.microsoftonline.com" };
		expect(await readMicrosoftInvoices(window, 5, "api-version=v")).toEqual({
			auth: true,
		});
	} finally {
		delete globalThis.location;
		globalThis.fetch = realFetch;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

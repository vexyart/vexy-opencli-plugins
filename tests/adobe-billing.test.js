// this_file: tests/adobe-billing.test.js
// Adobe Admin Console invoices through a fake page and a fake invoice API. Synthetic ids, orgs and tokens.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectAdobe, readAdobeInvoices } = await import(
	"../lib/adobe-billing.js"
);
await import("../vexy-adobe.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-adobe/invoices");
const pdfOf = (id) =>
	`https://anyware.adobe.com/billing/invoice.pdf/${id}?language=EN`;
const item = (id, extra = {}) => ({
	id: `900${id}`,
	date: `2099-0${id}-05T10:00:00-07:00`,
	start: `2099-0${id}-05T00:00:00-07:00`,
	end: `2099-0${id}-28T00:00:00-07:00`,
	gross: 24.6,
	net: 20,
	currency: "EUR",
	status: "PAID",
	type: "INVOICE",
	pdf: pdfOf(id),
	...extra,
});
const fakePage = (results) => {
	const queue = [...results];
	return {
		async goto() {},
		async wait() {},
		async evaluate() {
			return queue.length > 1 ? queue.shift() : queue[0];
		},
	};
};

test("invoices become rows marked number_missing, newest first, after the console loads", async () => {
	const rows = await list.func(
		fakePage([{ pending: true }, { items: [item(1), item(2)] }]),
		{},
	);
	expect(rows.map((row) => row.number)).toEqual(["9002", "9001"]);
	expect(rows[1]).toEqual({
		number: "9001",
		date: "2099-01-05",
		amount: 24.6,
		net: 20,
		currency: "EUR",
		status: "PAID",
		type: "INVOICE",
		period_start: "2099-01-05",
		period_end: "2099-01-28",
		pdf_url: pdfOf(1),
		number_missing: true,
	});
});

test("sign-in, a console that never loads, errors, empty lists, malformed and repeated invoices fail with typed errors", async () => {
	await expect(list.func(fakePage([{ auth: true }]), {})).rejects.toMatchObject(
		{
			hint: "Please sign in at https://adminconsole.adobe.com/account/billing-history",
		},
	);
	await expect(list.func(fakePage([{ pending: true }]), {})).rejects.toThrow(
		"did not load its organisation",
	);
	await expect(
		list.func(fakePage([{ error: "The Adobe invoice API answered 500." }]), {}),
	).rejects.toThrow("answered 500");
	await expect(list.func(fakePage([{ items: [] }]), {})).rejects.toThrow(
		"vexy-adobe invoices",
	);
	await expect(
		list.func(fakePage([{ items: [item(1), item(1)] }]), {}),
	).rejects.toThrow("share an id");
	for (const bad of [
		{ id: "x1" },
		{ date: "2099-01-05" },
		{ gross: "24.6" },
		{ net: null },
		{ currency: "euro" },
		{ pdf: "http://anyware.adobe.com/x" },
		{ pdf: "https://evil.example/x" },
		{ pdf: "not a url" },
	]) {
		expect(() => projectAdobe(item(1, bad))).toThrow("lacks");
	}
});

test("the browser reader uses the console token and organisation, and checks the paging headers", async () => {
	const org =
		"https://bps-il.adobe.io/jil-api/v2/organizations/ABC123@AdobeOrg";
	const store = {
		"adobeid_ims_access_token/CLIENT1/false/openid": JSON.stringify({
			tokenValue: "tok",
		}),
		other: "x",
	};
	let entries = [];
	let headers = { "x-page-count": "1", "x-total-count": "1" };
	let body = [
		{
			id: "1",
			dates: { invoiceDate: "d", billingStartDate: "s", billingEndDate: "e" },
			total: { amountWithTax: 2, amountWithoutTax: 1 },
			currency: { iso3code: "EUR" },
			invoiceStatus: "PAID",
			documentType: "INVOICE",
			link: { href: "h" },
		},
	];
	const calls = [];
	const realPerformance = globalThis.performance;
	globalThis.location = { host: "adminconsole.adobe.com" };
	globalThis.sessionStorage = store;
	Object.defineProperty(store, "getItem", {
		value: (name) => store[name] ?? null,
		enumerable: false,
	});
	globalThis.performance = {
		getEntriesByType: () => entries.map((name) => ({ name })),
	};
	globalThis.fetch = async (url, init) => {
		calls.push([url, init.headers.authorization, init.headers["x-api-key"]]);
		return {
			ok: true,
			status: 200,
			headers: new Map(Object.entries(headers)),
			json: async () => body,
		};
	};
	try {
		expect(await readAdobeInvoices()).toEqual({ pending: true });
		entries = ["https://bps-il.adobe.io/other", `${org}/contracts`];
		expect(await readAdobeInvoices()).toEqual({
			items: [
				{
					id: "1",
					date: "d",
					start: "s",
					end: "e",
					gross: 2,
					net: 1,
					currency: "EUR",
					status: "PAID",
					type: "INVOICE",
					pdf: "h",
				},
			],
		});
		expect(calls).toEqual([[`${org}/invoices`, "Bearer tok", "CLIENT1"]]);
		headers = { "x-page-count": "2", "x-total-count": "1" };
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe invoice API has more than one page.",
		});
		headers = { "x-page-count": "1", "x-total-count": "3" };
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe invoice API reported 3 invoices but listed 1.",
		});
		headers = { "x-total-count": "1" };
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe invoice API changed its shape.",
		});
		headers = { "x-page-count": "1", "x-total-count": "1" };
		entries = [
			`${org}/contracts`,
			"https://bps-il.adobe.io/jil-api/v2/organizations/OTHER@AdobeOrg/contracts",
		];
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe Admin Console loaded more than one organisation.",
		});
		entries = [`${org}/contracts`, `${org}/contracts/9/acquisition-summaries`];
		store["adobeid_ims_access_token/CLIENT2/false/openid"] = "x";
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe Admin Console holds more than one sign-in token.",
		});
		delete store["adobeid_ims_access_token/CLIENT2/false/openid"];
		body = { items: [] };
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe invoice API changed its shape.",
		});
		globalThis.fetch = async () => ({ ok: false, status: 401 });
		expect(await readAdobeInvoices()).toEqual({ auth: true });
		globalThis.fetch = async () => ({ ok: false, status: 500 });
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe invoice API answered 500.",
		});
		globalThis.fetch = async () => {
			throw new TypeError("offline");
		};
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe invoice API could not be reached.",
		});
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			headers: new Map(),
			json: async () => {
				throw new SyntaxError("html");
			},
		});
		expect(await readAdobeInvoices()).toEqual({
			error: "The Adobe invoice API changed its shape.",
		});
		entries = [
			"https://bps-il.adobe.io.evil.example/jil-api/v2/organizations/X@AdobeOrg/contracts",
		];
		expect(await readAdobeInvoices()).toEqual({ pending: true });
		store["adobeid_ims_access_token/CLIENT1/false/openid"] = "not json";
		expect(await readAdobeInvoices()).toEqual({ auth: true });
		globalThis.location = { host: "auth.services.adobe.com" };
		expect(await readAdobeInvoices()).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		delete globalThis.sessionStorage;
		globalThis.performance = realPerformance;
		globalThis.fetch = realFetch;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

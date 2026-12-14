// this_file: tests/joker-billing.test.js
// Joker.com top-up invoices through a fake page and a fake order API. Synthetic ids and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectJoker, readJokerTopUps } = await import(
	"../lib/joker-billing.js"
);
await import("../vexy-joker.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-joker/invoices");
const pdfOf = (id) => `https://joker.com/?mode=user&do_next=invoice&id=${id}`;
const item = (id, extra = {}) => ({
	id,
	date: `2099-01-0${id} 10:00:00.000000`,
	amount: "-50.0",
	currency: "EUR",
	invoice: `9000000${id}`,
	pdf: pdfOf(id),
	...extra,
});
const fakePage = (result) => ({
	async goto() {},
	async wait() {},
	async evaluate() {
		return result;
	},
});

test("top-ups become rows with the invoice number and PDF link, newest first", async () => {
	const rows = await list.func(
		fakePage({ items: [item(1), item(2, { invoice: "" })] }),
		{},
	);
	expect(rows).toEqual([
		{
			number: "2",
			date: "2099-01-02",
			amount: 50,
			currency: "EUR",
			order: "2",
			pdf_url: pdfOf(2),
			number_missing: true,
		},
		{
			number: "90000001",
			date: "2099-01-01",
			amount: 50,
			currency: "EUR",
			order: "1",
			pdf_url: pdfOf(1),
		},
	]);
});

test("sign-in, errors, bad months, empty lists, malformed and repeated rows fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://joker.com/user/orders",
	});
	await expect(
		list.func(fakePage({ error: "The Joker order API answered 500." }), {}),
	).rejects.toThrow("answered 500");
	for (const months of [0, 121, 1.5])
		await expect(
			list.func(fakePage({ items: [item(1)] }), { months }),
		).rejects.toThrow("--months");
	await expect(list.func(fakePage({ items: [] }), {})).rejects.toThrow(
		"vexy-joker invoices",
	);
	await expect(
		list.func(fakePage({ items: [item(1), item(1)] }), {}),
	).rejects.toThrow("share an id");
	await expect(
		list.func(
			fakePage({ items: [item(1), item(2, { invoice: "90000001" })] }),
			{},
		),
	).rejects.toThrow("share a number");
	for (const bad of [
		{ amount: "x" },
		{ amount: "" },
		{ amount: "50.0" },
		{ id: undefined },
		{ date: "2099-01-01" },
		{ currency: "euro" },
	]) {
		expect(() => projectJoker(item(1, bad))).toThrow("lacks");
	}
});

test("the browser reader pages until the window ends and reads invoice numbers from headers only", async () => {
	const orders = {
		1: {
			pages: 3,
			page_size: 2,
			items: [
				{
					id: 11,
					status: "ok",
					date: { date: "2099-03-01 10:00:00.0" },
					amount: "-50.0",
					currency: "EUR",
					details: [{ product: "credit-increase" }],
				},
				{
					id: 12,
					status: "ok",
					date: { date: "2099-02-20 10:00:00.0" },
					amount: "9.9",
					currency: "EUR",
					details: [{ product: "renew" }],
				},
			],
		},
		2: {
			pages: 3,
			page_size: 2,
			items: [
				{
					id: 13,
					status: "failed",
					date: { date: "2099-02-10 10:00:00.0" },
					amount: "-20.0",
					currency: "EUR",
					details: [{ product: "credit-increase" }],
				},
				{
					id: 14,
					status: "ok",
					date: { date: "2098-12-31 10:00:00.0" },
					amount: "-30.0",
					currency: "EUR",
					details: [{ product: "credit-increase" }],
				},
			],
		},
		3: { pages: 3, page_size: 2, items: [] },
	};
	const calls = [];
	let cancelled = 0;
	let pdfType = "application/pdf";
	let authenticated = true;
	globalThis.location = { host: "joker.com" };
	globalThis.fetch = async (url) => {
		calls.push(url);
		if (url === "/api/v1/config/app-settings")
			return {
				ok: true,
				status: 200,
				json: async () => ({ result: { authenticated } }),
			};
		const page = /orders\?page=(\d+)$/.exec(url)?.[1];
		if (page)
			return {
				ok: true,
				status: 200,
				json: async () => ({ result: orders[page] }),
			};
		return {
			ok: true,
			status: 200,
			headers: new Map([
				["content-type", pdfType],
				[
					"content-disposition",
					"attachment;filename=\"joker_com_invoice_77777777.pdf\"; filename*=UTF-8''x.pdf",
				],
			]),
			body: {
				cancel: async () => {
					cancelled += 1;
				},
			},
		};
	};
	try {
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({
			items: [
				{
					id: 11,
					date: "2099-03-01 10:00:00.0",
					amount: "-50.0",
					currency: "EUR",
					invoice: "77777777",
					pdf: "https://joker.com/?mode=user&do_next=invoice&id=11",
				},
			],
		});
		expect(calls).toEqual([
			"/api/v1/config/app-settings",
			"/api/v1/user/orders?page=1",
			"/api/v1/user/orders?page=2",
			"/api/v1/user/orders?page=3",
			"https://joker.com/?mode=user&do_next=invoice&id=11",
		]);
		expect(cancelled).toBe(1);
		expect(await readJokerTopUps("2099-01-01", 1)).toEqual({
			error: "The Joker order history did not end.",
		});
		orders[1].items.pop();
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({
			error: "The Joker order history page 1 was short.",
		});
		orders[1].items.push({
			id: 12,
			status: "ok",
			date: { date: "2099-02-20 10:00:00.0" },
			amount: "9.9",
			currency: "EUR",
			details: [{ product: "renew" }],
		});
		pdfType = "text/html";
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({
			error: "The Joker invoice of order 11 is not a PDF.",
		});
		pdfType = "application/pdf";
		orders[1].pages = "x";
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({
			error: "The Joker order API changed its shape.",
		});
		authenticated = false;
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({ auth: true });
		globalThis.fetch = async () => ({ ok: false, status: 403 });
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({ auth: true });
		globalThis.fetch = async () => ({ ok: false, status: 500 });
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({
			error: "The Joker order API answered 500.",
		});
		globalThis.fetch = async () => {
			throw new TypeError("offline");
		};
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({
			error: "The Joker order API could not be reached.",
		});
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => {
				throw new SyntaxError("html");
			},
		});
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({
			error: "The Joker order API changed its shape.",
		});
		globalThis.location = { host: "example.com" };
		expect(await readJokerTopUps("2099-01-01", 10)).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		globalThis.fetch = realFetch;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

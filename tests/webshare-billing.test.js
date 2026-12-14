// this_file: tests/webshare-billing.test.js
// Webshare transactions through a fake page. Synthetic ids, tokens and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectWebshare, readWebshareTransactions } = await import(
	"../lib/webshare-billing.js"
);
await import("../vexy-webshare.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-webshare/invoices");
const item = (n, extra = {}) => ({
	id: n,
	date: `2099-01-0${n}T10:00:00.000000Z`,
	amount: 12.5,
	status: "completed",
	reason: "Renewed plan",
	...extra,
});
const fakePage = (result) => ({
	async goto() {},
	async wait() {},
	async evaluate() {
		return result;
	},
});

test("transactions become dated rows marked number_missing, newest first", async () => {
	const rows = await list.func(fakePage({ items: [item(1), item(2)] }), {});
	expect(rows).toEqual([
		{
			number: "2",
			date: "2099-01-02",
			amount: 12.5,
			currency: "USD",
			status: "completed",
			reason: "Renewed plan",
			number_missing: true,
		},
		{
			number: "1",
			date: "2099-01-01",
			amount: 12.5,
			currency: "USD",
			status: "completed",
			reason: "Renewed plan",
			number_missing: true,
		},
	]);
});

test("sign-in, errors, empty lists, malformed and repeated transactions fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://dashboard.webshare.io/subscription/billing",
	});
	await expect(
		list.func(fakePage({ error: "The Webshare API answered 500." }), {}),
	).rejects.toThrow("answered 500");
	await expect(list.func(fakePage({ items: [] }), {})).rejects.toThrow();
	await expect(
		list.func(fakePage({ items: [item(1), item(1)] }), {}),
	).rejects.toThrow("share an id");
	expect(() => projectWebshare(item(1, { amount: "12.5" }))).toThrow("lacks");
	expect(() => projectWebshare(item(1, { id: undefined }))).toThrow("lacks");
});

test("the browser reader sends the cookie token, follows next on the API host only", async () => {
	const calls = [];
	const first =
		"https://proxy.webshare.io/api/v2/payment/transaction/?page_size=100";
	const second =
		"https://proxy.webshare.io/api/v2/payment/transaction/?page=2&page_size=100";
	const routes = {
		[first]: { count: 2, results: [{ id: 1 }], next: second },
		[second]: { count: 2, results: [{ id: 2 }], next: null },
	};
	globalThis.location = {
		host: "dashboard.webshare.io",
		pathname: "/subscription/billing",
	};
	globalThis.document = { cookie: "other=1; newDesignLoginToken=tok%20en" };
	globalThis.fetch = async (url, init) => {
		calls.push([url, init.headers.authorization]);
		return {
			ok: url in routes,
			status: url in routes ? 200 : 404,
			json: async () => routes[url],
		};
	};
	try {
		expect(
			(await readWebshareTransactions(5)).items.map((row) => row.id),
		).toEqual([1, 2]);
		expect(calls).toEqual([
			[first, "Token tok en"],
			[second, "Token tok en"],
		]);
		routes[first].count = 3;
		expect(await readWebshareTransactions(5)).toEqual({
			error: "The Webshare API reported 3 transactions but listed 2.",
		});
		routes[first].count = 2;
		routes[second].next = second;
		expect(await readWebshareTransactions(3)).toEqual({
			error: "The Webshare transaction list did not end.",
		});
		for (const next of [
			"https://evil.example/x",
			"not a url",
			"http://proxy.webshare.io/x",
		]) {
			routes[first].next = next;
			expect(await readWebshareTransactions(5)).toEqual({
				error: "The Webshare transaction list pointed outside its API.",
			});
		}
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({ results: "x" }),
		});
		expect(await readWebshareTransactions(5)).toEqual({
			error: "The Webshare API changed its shape.",
		});
		globalThis.fetch = async () => {
			throw new TypeError("offline");
		};
		expect(await readWebshareTransactions(5)).toEqual({
			error: "The Webshare API could not be reached.",
		});
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => {
				throw new SyntaxError("html");
			},
		});
		expect(await readWebshareTransactions(5)).toEqual({
			error: "The Webshare API changed its shape.",
		});
		globalThis.fetch = async () => ({ ok: false, status: 500 });
		expect(await readWebshareTransactions(5)).toEqual({
			error: "The Webshare API answered 500.",
		});
		globalThis.fetch = async () => ({ ok: false, status: 401 });
		expect(await readWebshareTransactions(5)).toEqual({ auth: true });
		globalThis.document = { cookie: "other=1" };
		expect(await readWebshareTransactions(5)).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		delete globalThis.document;
		globalThis.fetch = realFetch;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

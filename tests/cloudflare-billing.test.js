// this_file: tests/cloudflare-billing.test.js
// Cloudflare billing history through a fake page. Synthetic ids, numbers and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectCloudflare, readCloudflareHistory } = await import(
	"../lib/cloudflare-billing.js"
);
await import("../vexy-cloudflare.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-cloudflare/invoices");
const item = (n, extra = {}) => ({
	id: `id-${n}`,
	type: "invoice",
	occurred: "2099-01-02T03:04:05Z",
	amount: 5,
	currency: "usd",
	number: `IN-0000${n}`,
	status: "CLOSED",
	...extra,
});
const fakePage = (result) => ({
	async goto() {},
	async evaluate() {
		return result;
	},
});

test("history items become dated rows, de-duplicated and newest first", async () => {
	const rows = await list.func(
		fakePage({
			items: [item(1), item(1), item(2, { occurred: "2099-02-01T00:00:00Z" })],
		}),
		{},
	);
	expect(rows).toEqual([
		{
			number: "IN-00002",
			date: "2099-02-01",
			amount: 5,
			currency: "USD",
			type: "invoice",
			status: "CLOSED",
		},
		{
			number: "IN-00001",
			date: "2099-01-02",
			amount: 5,
			currency: "USD",
			type: "invoice",
			status: "CLOSED",
		},
	]);
});

test("sign-in, errors, empty history and malformed items fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://dash.cloudflare.com/",
	});
	await expect(
		list.func(fakePage({ error: "The Cloudflare API answered 500." }), {}),
	).rejects.toThrow("answered 500");
	await expect(list.func(fakePage({ items: [] }), {})).rejects.toThrow();
	expect(() => projectCloudflare(item(1, { number: "" }))).toThrow("lacks");
	expect(() => projectCloudflare(item(1, { amount: "5" }))).toThrow("lacks");
	await expect(
		list.func(
			fakePage({
				items: [item(1, { id: undefined }), item(2, { id: undefined })],
			}),
			{},
		),
	).rejects.toThrow("no id");
});

test("the browser reader pages every account until next_page is false", async () => {
	const calls = [];
	const routes = {
		"/api/v4/accounts?per_page=50": { success: true, result: [{ id: "a1" }] },
		"/api/v4/accounts/a1/billing/history?per_page=1&page=1": {
			success: true,
			result: [{ id: "x", receipt_id: "IN-1" }],
			result_info: { next_page: true },
		},
		"/api/v4/accounts/a1/billing/history?per_page=1&page=2": {
			success: true,
			result: [{ id: "y", receipt_id: "IN-2" }],
			result_info: { next_page: false },
		},
	};
	globalThis.location = { host: "dash.cloudflare.com", pathname: "/home" };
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
			(await readCloudflareHistory(1, 5)).items.map((row) => row.number),
		).toEqual(["IN-1", "IN-2"]);
		routes[
			"/api/v4/accounts/a1/billing/history?per_page=1&page=2"
		].result_info = {};
		expect(await readCloudflareHistory(1, 5)).toEqual({
			error: "The Cloudflare API changed its shape.",
		});
		routes[
			"/api/v4/accounts/a1/billing/history?per_page=1&page=2"
		].result_info = { next_page: true };
		expect(await readCloudflareHistory(1, 2)).toEqual({
			error: "The Cloudflare billing history did not end.",
		});
		routes["/api/v4/accounts?per_page=50"].result_info = { total_pages: 2 };
		expect(await readCloudflareHistory(1, 5)).toEqual({
			error: "More Cloudflare accounts than one page; not read.",
		});
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({ success: true, result: "x" }),
		});
		expect(await readCloudflareHistory(1, 5)).toEqual({
			error: "The Cloudflare API changed its shape.",
		});
		globalThis.fetch = async () => ({ ok: false, status: 403 });
		expect(await readCloudflareHistory(1, 5)).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		globalThis.fetch = realFetch;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

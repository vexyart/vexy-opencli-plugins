// this_file: tests/replicate-billing.test.js
// Replicate billing through a fake page and fake fetch. Synthetic organisation, ids and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectReplicate, readReplicateBilling } = await import(
	"../lib/replicate-billing.js"
);
await import("../vexy-replicate.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-replicate/invoices");
const credits = definitions.get("vexy-replicate/credits");
const item = (id, start, extra = {}) => ({
	id,
	start,
	end: null,
	status: "FINALIZED",
	type: "monthly-usage",
	total: "0",
	url: `https://replicate.com/orgs/example-org/invoices/${id}`,
	...extra,
});
const fakePage = (result) => ({
	async goto() {},
	async wait() {},
	async evaluate() {
		return result;
	},
});

test("invoices become rows marked number_missing, newest first, and credits are read", async () => {
	const result = {
		items: [
			item("inv-a", "2099-01-01"),
			item("inv-b", "2099-02-01", { total: "12.50", status: "DRAFT" }),
		],
		credit: "5",
		outstanding: "0.25",
	};
	expect(await list.func(fakePage(result), {})).toEqual([
		{
			number: "inv-b",
			date: "2099-02-01",
			period_end: "",
			amount: 12.5,
			currency: "USD",
			status: "draft",
			type: "monthly-usage",
			url: "https://replicate.com/orgs/example-org/invoices/inv-b",
			number_missing: true,
		},
		{
			number: "inv-a",
			date: "2099-01-01",
			period_end: "",
			amount: 0,
			currency: "USD",
			status: "finalized",
			type: "monthly-usage",
			url: "https://replicate.com/orgs/example-org/invoices/inv-a",
			number_missing: true,
		},
	]);
	expect(await credits.func(fakePage(result), {})).toEqual([
		{ unused_credit: 5, outstanding_balance: 0.25, currency: "USD" },
	]);
});

test("sign-in, no organisation, errors, empty lists and malformed invoices fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
	});
	await expect(list.func(fakePage({ org: false }), {})).rejects.toThrow(
		"switch-account",
	);
	await expect(
		list.func(fakePage({ error: "The Replicate API answered 500." }), {}),
	).rejects.toThrow("answered 500");
	await expect(
		list.func(fakePage({ items: [], credit: "0", outstanding: "0" }), {}),
	).rejects.toMatchObject({ code: "EMPTY_RESULT" });
	await expect(
		list.func(
			fakePage({
				items: [item("inv-a", "2099-01-01"), item("inv-a", "2099-01-01")],
			}),
			{},
		),
	).rejects.toThrow("share an id");
	expect(() =>
		projectReplicate(item("inv-a", "2099-01-01", { total: 0 })),
	).toThrow("not an amount");
	expect(() => projectReplicate(item("inv-a", "soon"))).toThrow("lacks");
	for (const url of [
		"https://replicate.com/orgs/x/invoices/inv-b",
		"https://evil.example/orgs/x/invoices/inv-a",
		"http://replicate.com/orgs/x/invoices/inv-a",
		"https://replicate.com/account",
		null,
	]) {
		expect(() =>
			projectReplicate(item("inv-a", "2099-01-01", { url })),
		).toThrow("links outside");
	}
	await expect(
		credits.func(fakePage({ items: [], credit: "n/a", outstanding: "0" }), {}),
	).rejects.toThrow("not an amount");
});

test("the browser reader takes the one organisation the page links to and reads its API", async () => {
	const calls = [];
	const anchors = (hrefs) =>
		hrefs.map((href) => ({ getAttribute: () => href }));
	const bodies = {
		"/api/organizations/example-org/invoices": {
			invoices: [
				{
					id: "inv-a",
					started_on: "2099-01-01",
					ended_before: "2099-02-01",
					status: "FINALIZED",
					type: "monthly-usage",
					total_cost: "0",
				},
			],
			invoice_urls: {
				"inv-a": "https://replicate.com/orgs/example-org/invoices/inv-a",
			},
		},
		"/api/organizations/example-org/unused-credit": { unused_credit: "0" },
		"/api/organizations/example-org/current-invoice-balance": {
			outstanding_balance: "0",
		},
	};
	globalThis.location = {
		host: "replicate.com",
		pathname: "/account/billing",
		href: "https://replicate.com/account/billing",
	};
	globalThis.document = {
		querySelectorAll: () =>
			anchors([
				"/orgs/example-org/settings/billing/edit",
				"https://replicate.com/orgs/example-org/invoices/inv-a",
			]),
	};
	globalThis.fetch = async (url) => {
		calls.push(url);
		return {
			ok: url in bodies,
			status: url in bodies ? 200 : 404,
			json: async () => bodies[url],
		};
	};
	try {
		const result = await readReplicateBilling();
		expect(result.items).toEqual([
			{
				id: "inv-a",
				start: "2099-01-01",
				end: "2099-02-01",
				status: "FINALIZED",
				type: "monthly-usage",
				total: "0",
				url: "https://replicate.com/orgs/example-org/invoices/inv-a",
			},
		]);
		expect(calls).toEqual(Object.keys(bodies));
		globalThis.document = {
			querySelectorAll: () =>
				anchors(["/orgs/example-org/x", "/orgs/other-org/x"]),
		};
		expect(await readReplicateBilling()).toEqual({
			error: "The Replicate billing page links to more than one organisation.",
		});
		globalThis.document = {
			querySelectorAll: () =>
				anchors(["https://evil.example/orgs/example-org/x"]),
		};
		expect(await readReplicateBilling()).toEqual({ org: false });
		globalThis.document = {
			querySelectorAll: () => anchors(["/orgs/example-org/x"]),
		};
		globalThis.fetch = async () => ({ ok: false, status: 403 });
		expect(await readReplicateBilling()).toEqual({ auth: true });
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				invoices: [],
				invoice_urls: {},
				next: "/api/x?page=2",
			}),
		});
		expect(await readReplicateBilling()).toEqual({
			error:
				"The Replicate invoice list is now paged; the reader needs updating.",
		});
		globalThis.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({ invoices: "x" }),
		});
		expect(await readReplicateBilling()).toEqual({
			error: "The Replicate API changed its shape.",
		});
		globalThis.fetch = async () => {
			throw new TypeError("offline");
		};
		expect(await readReplicateBilling()).toEqual({
			error: "The Replicate API could not be reached.",
		});
		globalThis.location = {
			host: "replicate.com",
			pathname: "/signin",
			href: "https://replicate.com/signin",
		};
		expect(await readReplicateBilling()).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		delete globalThis.document;
		globalThis.fetch = realFetch;
	}
});

test("both commands are reads", () => {
	expect(list.access).toBe("read");
	expect(credits.access).toBe("read");
});

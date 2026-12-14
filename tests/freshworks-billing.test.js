// this_file: tests/freshworks-billing.test.js
// Freshworks invoices through a fake page and fake fetch. Synthetic host, ids, tokens and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { freshworksHost, projectFreshworks, readFreshworksInvoices } =
	await import("../lib/freshworks-billing.js");
await import("../vexy-freshworks.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-freshworks/invoices");
const item = (id, issued, extra = {}) => ({
	id,
	issued,
	due: issued,
	status: "PAID",
	total: 4500,
	owed: 0,
	currency: "USD",
	deleted: false,
	voided: false,
	...extra,
});
const fakePage = (result) => {
	const visits = [];
	return {
		visits,
		async goto(url) {
			visits.push(url);
		},
		async wait() {},
		async evaluate() {
			return result;
		},
	};
};

test("invoices become rows in currency units, newest first, read from the given organisation host", async () => {
	const page = fakePage({
		items: [
			item("FW1001", "2099-01-05T00:00:00.000+00:00"),
			item("FW1002", "2099-02-05T00:00:00.000+00:00", {
				total: 1999,
				owed: 100,
				status: "NOT_PAID",
			}),
		],
	});
	expect(await list.func(page, { host: "Example-Org.freshworks.com" })).toEqual(
		[
			{
				number: "FW1002",
				date: "2099-02-05",
				due_date: "2099-02-05",
				amount: 19.99,
				amount_due: 1,
				currency: "USD",
				status: "not_paid",
			},
			{
				number: "FW1001",
				date: "2099-01-05",
				due_date: "2099-01-05",
				amount: 45,
				amount_due: 0,
				currency: "USD",
				status: "paid",
			},
		],
	);
	expect(page.visits).toEqual([
		"https://example-org.freshworks.com/subscriptions",
	]);
});

test("bad hosts, sign-in, errors, empty lists and malformed invoices fail with typed errors", async () => {
	for (const host of [
		"example.com",
		"a.b.freshworks.com",
		"freshworks.com",
		"x.freshworks.com.evil.example",
		"",
		undefined,
		"x.freshdesk.com",
	]) {
		expect(() => freshworksHost(host), String(host)).toThrow("--host must be");
	}
	await expect(
		list.func(fakePage({ items: [] }), { host: "evil.example" }),
	).rejects.toMatchObject({ code: "ARGUMENT" });
	await expect(
		list.func(fakePage({ auth: true }), { host: "x.freshworks.com" }),
	).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
	await expect(
		list.func(fakePage({ error: "The Freshworks API answered 500." }), {
			host: "x.freshworks.com",
		}),
	).rejects.toThrow("answered 500");
	await expect(
		list.func(fakePage({ items: [] }), { host: "x.freshworks.com" }),
	).rejects.toMatchObject({ code: "EMPTY_RESULT" });
	await expect(
		list.func(
			fakePage({
				items: [
					item("FW1", "2099-01-05T00:00:00Z"),
					item("FW1", "2099-01-05T00:00:00Z"),
				],
			}),
			{ host: "x.freshworks.com" },
		),
	).rejects.toThrow("share a number");
	expect(() => projectFreshworks(item("FW1", "soon"))).toThrow("lacks");
	expect(() =>
		projectFreshworks(item("FW1", "2099-01-05T00:00:00Z", { total: "45" })),
	).toThrow("lacks");
	expect(
		projectFreshworks(item("FW1", "2099-01-05T00:00:00Z", { voided: true }))
			.status,
	).toBe("voided");
	expect(() =>
		projectFreshworks(item("FW1", "2099-01-05T00:00:00Z", { owed: "x" })),
	).toThrow("unreadable amount due");
});

test("the browser reader pages from zero, sends the rotating token and checks the total", async () => {
	const calls = [];
	let serial = 0;
	const invoice = (n) => ({
		invoice_id: `FW${n}`,
		invoice_doc_date: "2099-01-05T00:00:00Z",
		invoice_due_date: "2099-01-05T00:00:00Z",
		invoice_status: "PAID",
		total_in_cents: 100,
		amount_due_in_cents: 0,
		currency_code: "USD",
	});
	let pages = {
		0: {
			content: [invoice(1), invoice(2)],
			last: false,
			total_elements: 3,
			number: 0,
		},
		1: { content: [invoice(3)], last: true, total_elements: 3, number: 1 },
	};
	globalThis.location = {
		host: "example-org.freshworks.com",
		pathname: "/subscriptions",
	};
	globalThis.fetch = async (url, init) => {
		calls.push([
			url,
			init.method ?? "GET",
			init.headers["x-xsrf-token"] ?? null,
			init.body ?? null,
		]);
		serial += 1;
		const headers = {
			get: (name) => (name === "x-xsrf-token" ? `tok${serial}` : null),
		};
		if (url === "/api/v2/ubx/organisations/-/subscriptions")
			return {
				ok: true,
				status: 200,
				headers,
				json: async () => ({ list: [{ subscription: { id: 7 } }] }),
			};
		const page = Number(/page=(\d+)/.exec(url)[1]);
		return { ok: true, status: 200, headers, json: async () => pages[page] };
	};
	try {
		const result = await readFreshworksInvoices(
			"example-org.freshworks.com",
			25,
			5,
		);
		expect(result.items.map((row) => row.id)).toEqual(["FW1", "FW2", "FW3"]);
		expect(calls).toEqual([
			["/api/v2/ubx/organisations/-/subscriptions", "GET", null, null],
			[
				"/api/v2/ubx/invoices/list?page=0&size=25",
				"POST",
				"tok1",
				'{"subscription_ids":["7"]}',
			],
			[
				"/api/v2/ubx/invoices/list?page=1&size=25",
				"POST",
				"tok2",
				'{"subscription_ids":["7"]}',
			],
		]);
		pages[0].total_elements = 4;
		expect(
			await readFreshworksInvoices("example-org.freshworks.com", 25, 5),
		).toEqual({
			error: "Freshworks reported 4 invoices for a subscription but listed 3.",
		});
		pages[0].total_elements = 3;
		pages[1] = { ...pages[1], number: 0 };
		expect(
			await readFreshworksInvoices("example-org.freshworks.com", 25, 5),
		).toEqual({ error: "The Freshworks invoice list changed its shape." });
		pages = {
			0: { content: [invoice(1)], last: false, total_elements: 9, number: 0 },
			1: { content: [], last: false, total_elements: 9, number: 1 },
		};
		expect(
			await readFreshworksInvoices("example-org.freshworks.com", 25, 5),
		).toEqual({
			error:
				"The Freshworks invoice list returned an empty page before its end.",
		});
		globalThis.fetch = async () => ({
			ok: false,
			status: 403,
			headers: { get: () => null },
		});
		expect(
			await readFreshworksInvoices("example-org.freshworks.com", 25, 5),
		).toEqual({ auth: true });
		globalThis.fetch = async (url) =>
			url.includes("subscriptions")
				? {
						ok: true,
						status: 200,
						headers: { get: () => "tok" },
						json: async () => ({ list: [{ subscription: { id: 7 } }] }),
					}
				: { ok: false, status: 403, headers: { get: () => null } };
		expect(
			await readFreshworksInvoices("example-org.freshworks.com", 25, 5),
		).toEqual({ error: "The Freshworks API refused the request token." });
		globalThis.fetch = async () => {
			throw new TypeError("offline");
		};
		expect(
			await readFreshworksInvoices("example-org.freshworks.com", 25, 5),
		).toEqual({ error: "The Freshworks API could not be reached." });
		globalThis.location = { host: "other.freshworks.com", pathname: "/" };
		expect(
			await readFreshworksInvoices("example-org.freshworks.com", 25, 5),
		).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		globalThis.fetch = realFetch;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

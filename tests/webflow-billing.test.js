// this_file: tests/webflow-billing.test.js
// Webflow invoice routes through a fake page. Synthetic ids, numbers and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectWebflow, readWebflowInvoices } = await import(
	"../lib/webflow-billing.js"
);
await import("../vexy-webflow.js");
const realFetch = globalThis.fetch;
const list = definitions.get("vexy-webflow/invoices");
const pdf = definitions.get("vexy-webflow/invoice-pdf");
const invoice = (n, extra = {}) => ({
	workspace: "example-ws",
	id: `in_${n}`,
	number: `EXAMPLE-${n}`,
	created: 4070908800,
	total: 2300,
	currency: "usd",
	status: "paid",
	pdf: `https://pay.stripe.com/invoice/acct_x/tok${n}/pdf`,
	...extra,
});
const fakePage = (result) => {
	const visited = [];
	return {
		visited,
		async goto(url) {
			visited.push(url);
		},
		async evaluate() {
			return result;
		},
	};
};

test("Stripe invoice objects become dated rows in major currency units", async () => {
	const page = fakePage({
		invoices: [
			invoice(1),
			invoice(1),
			invoice(2, { total: 500, currency: "jpy" }),
		],
	});
	expect(await list.func(page, {})).toEqual([
		{
			number: "EXAMPLE-1",
			date: "2099-01-01",
			amount: 23,
			currency: "USD",
			status: "paid",
			workspace: "example-ws",
			pdf_url: "https://pay.stripe.com/invoice/acct_x/tok1/pdf",
		},
		{
			number: "EXAMPLE-2",
			date: "2099-01-01",
			amount: 500,
			currency: "JPY",
			status: "paid",
			workspace: "example-ws",
			pdf_url: "https://pay.stripe.com/invoice/acct_x/tok2/pdf",
		},
	]);
	expect(page.visited).toEqual(["https://webflow.com/dashboard"]);
});

test("signed out, route errors and empty lists fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://webflow.com/login",
	});
	await expect(
		list.func(fakePage({ error: "/api/workspaces answered 500" }), {}),
	).rejects.toThrow("answered 500");
	await expect(list.func(fakePage({ invoices: [] }), {})).rejects.toThrow();
});

test("an unnumbered invoice keeps its Stripe id; a foreign PDF host or broken id is refused", () => {
	expect(projectWebflow(invoice(1, { number: null }))).toMatchObject({
		number: "in_1",
		number_missing: true,
	});
	expect(() => projectWebflow(invoice(1, { id: "x" }))).toThrow("lacks");
	expect(() =>
		projectWebflow(invoice(1, { pdf: "https://evil.example/x.pdf" })),
	).toThrow("lacks");
	expect(() => projectWebflow(invoice(1, { total: 12.5 }))).toThrow("lacks");
});

test("the browser reader pages through every workspace with starting_after", async () => {
	const calls = [];
	const routes = {
		"/api/workspaces": {
			workspaces: [
				{ slug: "a", billingTarget: "t1" },
				{ slug: "b", billingTarget: "t2" },
			],
		},
		"/api/billing/t1": { target: { stripe: { customerId: "cus_1" } } },
		"/api/billing/t2": { target: { stripe: {} } },
		"/api/stripe/customers/cus_1/invoices?count=2": {
			data: [{ id: "in_a" }, { id: "in_b" }],
			has_more: true,
		},
		"/api/stripe/customers/cus_1/invoices?count=2&starting_after=in_b": {
			data: [{ id: "in_c" }],
			has_more: false,
		},
	};
	globalThis.location = { host: "webflow.com", pathname: "/dashboard" };
	globalThis.fetch = async (path) => {
		calls.push(path);
		return {
			ok: path in routes,
			status: path in routes ? 200 : 404,
			json: async () => routes[path],
		};
	};
	try {
		const result = await readWebflowInvoices(2, 5);
		expect(result.invoices.map((row) => [row.workspace, row.id])).toEqual([
			["a", "in_a"],
			["a", "in_b"],
			["a", "in_c"],
		]);
		globalThis.fetch = async () => ({ ok: false, status: 401 });
		expect(await readWebflowInvoices(2, 5)).toEqual({ auth: true });
		globalThis.location = { host: "webflow.com", pathname: "/login" };
		expect(await readWebflowInvoices(2, 5)).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		globalThis.fetch = realFetch;
	}
});

test("invoice-pdf refuses an unlisted invoice and every command is a read", async () => {
	await expect(
		pdf.func(fakePage({ invoices: [invoice(1)] }), {
			number: "OTHER",
			out: "/tmp/never.pdf",
		}),
	).rejects.toThrow("not in the Webflow");
	for (const command of [list, pdf]) expect(command.access).toBe("read");
});

test("drafts and unbilled workspaces are skipped with warnings; a changed shape fails", async () => {
	const warn = console.warn;
	const warnings = [];
	console.warn = (message) => warnings.push(message);
	try {
		const rows = await list.func(
			fakePage({
				invoices: [invoice(1), invoice(2, { status: "draft", pdf: null })],
				unbilled: 1,
			}),
			{},
		);
		expect(rows.map((row) => row.number)).toEqual(["EXAMPLE-1"]);
		expect(warnings).toEqual([
			"Skipped 1 Webflow workspace(s) without a billing customer.",
			"Skipped 1 draft Webflow invoice(s).",
		]);
	} finally {
		console.warn = warn;
	}
	await expect(
		list.func(
			fakePage({
				invoices: [
					invoice(1, { workspace: "a" }),
					invoice(9, { number: "EXAMPLE-1", workspace: "b" }),
				],
			}),
			{},
		),
	).resolves.toHaveLength(2);
	await expect(
		pdf.func(
			fakePage({
				invoices: [
					invoice(1, { workspace: "a" }),
					invoice(9, { number: "EXAMPLE-1", workspace: "b" }),
				],
			}),
			{ number: "EXAMPLE-1", out: "/tmp/never.pdf" },
		),
	).rejects.toThrow("more than one workspace");
});

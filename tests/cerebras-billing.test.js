// this_file: tests/cerebras-billing.test.js
// Cerebras invoice history through a fake page. Synthetic ids, links and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectCerebrasRow, readCerebrasOrg } = await import(
	"../lib/cerebras-billing.js"
);
await import("../vexy-cerebras.js");
const list = definitions.get("vexy-cerebras/invoices");
const stripe = (n) => `https://invoice.stripe.com/i/acct_X/live_${n}`;

/** A fake page that answers each browser callback by its name. */
function fakePage({
	org = "org_abc",
	rows = [],
	links = [],
	hosted = {},
	openOk = true,
	clickedDate,
}) {
	const visited = [];
	let opened = -1;
	return {
		visited,
		async goto(url) {
			visited.push(url);
		},
		async wait() {},
		async evaluate(fn, action, index) {
			if (fn.name === "readCerebrasOrg") return org ? { org } : { auth: true };
			if (fn.name === "readCerebrasTable") return { rows };
			if (fn.name === "cerebrasDialog" && action === "open") {
				opened = index;
				return { ok: openOk, date: clickedDate ?? rows[index]?.date };
			}
			if (fn.name === "cerebrasDialog") return { href: links[opened] || "" };
			if (fn.name === "readHostedInvoiceLines")
				return { host: "invoice.stripe.com", lines: hosted[visited.at(-1)] };
			throw new Error(`unexpected callback ${fn.name}`);
		},
	};
}

test("rows get their numbers from the Stripe-hosted pages, one reload per row", async () => {
	const rows = [
		{ date: "2099-01-05 10:00 UTC", status: "PAID", paid: "$100.00" },
		{ date: "2099-02-05 10:00 UTC", status: "PAID", paid: "$1,200.50" },
	];
	const hosted = {
		[stripe(1)]: ["Invoice number", "AB-0001", "Date paid", "January 5, 2099"],
		[stripe(2)]: ["Invoice number", "AB-0002", "Date paid", "February 5, 2099"],
	};
	const page = fakePage({ rows, links: [stripe(1), stripe(2)], hosted });
	expect(await list.func(page, {})).toEqual([
		{
			number: "AB-0002",
			date: "2099-02-05",
			amount: 1200.5,
			currency: "USD",
			status: "PAID",
		},
		{
			number: "AB-0001",
			date: "2099-01-05",
			amount: 100,
			currency: "USD",
			status: "PAID",
		},
	]);
	expect(page.visited).toEqual([
		"https://cloud.cerebras.ai/",
		"https://cloud.cerebras.ai/platform/org_abc/billing/payment",
		"https://cloud.cerebras.ai/platform/org_abc/billing/payment?row=1",
		"https://cloud.cerebras.ai/platform/org_abc/billing/payment?row=2",
		stripe(1),
		stripe(2),
	]);
});

test("sign-in, empty history, missing links and repeated links fail with typed errors", async () => {
	await expect(list.func(fakePage({ org: "" }), {})).rejects.toMatchObject({
		hint: "Please sign in at https://cloud.cerebras.ai/",
	});
	await expect(list.func(fakePage({ rows: [] }), {})).rejects.toThrow();
	const row = { date: "2099-01-05 10:00 UTC", status: "PAID", paid: "$1.00" };
	await expect(list.func(fakePage({ rows: [row] }), {})).rejects.toThrow(
		"showed no Stripe link",
	);
	await expect(
		list.func(
			fakePage({ rows: [row, row], links: [stripe(1), stripe(1)] }),
			{},
		),
	).rejects.toThrow("same Stripe link");
	expect(() =>
		projectCerebrasRow({ ...row, paid: "n/a", href: stripe(1) }),
	).toThrow("lacks");
	await expect(
		list.func(fakePage({ rows: [row], links: [stripe(1)], openOk: false }), {}),
	).rejects.toThrow("could not be opened");
	await expect(
		list.func(
			fakePage({
				rows: [row],
				links: [stripe(1)],
				clickedDate: "2099-03-01 10:00 UTC",
			}),
			{},
		),
	).rejects.toThrow("moved between reloads");
	const nameless = { [stripe(1)]: ["Date paid", "January 5, 2099"] };
	await expect(
		list.func(
			fakePage({ rows: [row], links: [stripe(1)], hosted: nameless }),
			{},
		),
	).rejects.toThrow("showed no number");
});

test("the organisation id comes from the console address", () => {
	globalThis.location = {
		host: "cloud.cerebras.ai",
		pathname: "/platform/org_abc123/project/prj_x/get-started",
	};
	try {
		expect(readCerebrasOrg()).toEqual({ org: "org_abc123" });
		globalThis.location = {
			host: "cloud.cerebras.ai",
			pathname: "/platform/org_abc123",
		};
		expect(readCerebrasOrg()).toEqual({ org: "org_abc123" });
		globalThis.location = { host: "cloud.cerebras.ai", pathname: "/login" };
		expect(readCerebrasOrg()).toEqual({ auth: true });
		globalThis.location = { host: "cloud.cerebras.ai", pathname: "/" };
		expect(readCerebrasOrg()).toEqual({ pending: true });
		globalThis.location = { host: "accounts.example.com", pathname: "/" };
		expect(readCerebrasOrg()).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
	}
});

test("the command is a read", () => expect(list.access).toBe("read"));

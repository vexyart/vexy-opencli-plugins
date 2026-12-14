// this_file: tests/brave-billing.test.js
// Brave Search API invoices through a fake page. Synthetic links, numbers and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectBraveRow } = await import("../lib/brave-billing.js");
await import("../vexy-brave.js");
const list = definitions.get("vexy-brave/invoices");
const stripe = (n) => `https://invoice.stripe.com/i/acct_X/live_${n}`;
const row = (n, extra = {}) => ({
	date: `Jan ${n}, 2099`,
	type: "Plan charge",
	status: "paid",
	total: "$5.00",
	href: stripe(n),
	...extra,
});

/** A fake page: `pages` are the table states shown after the filter, in Next order. */
function fakePage({ initial, pages, limitOk = true, auth = false }) {
	const visited = [];
	let shown = initial;
	let index = 0;
	return {
		visited,
		async goto(url) {
			visited.push(url);
		},
		async wait() {},
		async evaluate(fn, action) {
			if (fn.name === "readBraveInvoices") {
				if (auth) return { auth: true };
				return {
					rows: shown,
					next: index < pages.length - 1,
					first: shown[0]?.href || "",
				};
			}
			if (fn.name === "braveControl" && action === "limit") {
				if (limitOk) shown = pages[0];
				return { ok: limitOk };
			}
			if (fn.name === "braveControl") {
				index += 1;
				shown = pages[index];
				return { ok: true };
			}
			if (fn.name === "readHostedInvoiceLines") {
				const n = visited.at(-1).split("_").at(-1);
				return {
					host: "invoice.stripe.com",
					lines: [
						"Invoice number",
						`AB-000${n}`,
						"Date paid",
						`January ${n}, 2099`,
					],
				};
			}
			throw new Error(`unexpected callback ${fn.name}`);
		},
	};
}

test("the filter widens the first page, Next pages are read, numbers come from Stripe", async () => {
	const page = fakePage({
		initial: [row(3)],
		pages: [[row(3), row(2)], [row(1)]],
	});
	const rows = await list.func(page, {});
	expect(rows.map((r) => r.number)).toEqual(["AB-0003", "AB-0002", "AB-0001"]);
	expect(rows[0]).toEqual({
		number: "AB-0003",
		date: "2099-01-03",
		amount: 5,
		currency: "USD",
		type: "Plan charge",
		status: "paid",
	});
	expect(page.visited).toEqual([
		"https://api-dashboard.search.brave.com/app/invoicing",
		stripe(3),
		stripe(2),
		stripe(1),
	]);
});

test("a single page skips the filter and is read as shown", async () => {
	const rows = await list.func(
		fakePage({ initial: [row(1)], pages: [[row(1)]], limitOk: false }),
		{},
	);
	expect(rows.map((r) => r.number)).toEqual(["AB-0001"]);
});

test("a filter that does not widen the list, a dead Next button and shared links fail loudly", async () => {
	const unwidened = fakePage({
		initial: [row(2)],
		pages: [[row(2)], [row(1)]],
	});
	await expect(list.func(unwidened, {})).rejects.toThrow("did not widen");
	const deadNext = fakePage({
		initial: [row(3)],
		pages: [[row(3), row(2)], [row(1)]],
		limitOk: false,
	});
	const evaluate = deadNext.evaluate;
	deadNext.evaluate = async (fn, action) =>
		fn.name === "braveControl" && action === "next"
			? { ok: false }
			: evaluate(fn, action);
	await expect(list.func(deadNext, {})).rejects.toThrow(
		"Next button could not be clicked",
	);
	await expect(
		list.func(
			fakePage({ initial: [row(1), row(1)], pages: [[row(1), row(1)]] }),
			{},
		),
	).rejects.toThrow("share a Stripe link");
});

test("sign-in and malformed rows fail with typed errors", async () => {
	await expect(
		list.func(fakePage({ initial: [], pages: [[]], auth: true }), {}),
	).rejects.toMatchObject({
		hint: "Please sign in at https://api-dashboard.search.brave.com/app/invoicing",
	});
	expect(() => projectBraveRow(row(1, { href: "" }))).toThrow("lacks");
	expect(() => projectBraveRow(row(1, { date: "soon" }))).toThrow("lacks");
	expect(() => projectBraveRow(row(1, { total: "n/a" }))).toThrow("lacks");
});

test("the command is a read", () => expect(list.access).toBe("read"));

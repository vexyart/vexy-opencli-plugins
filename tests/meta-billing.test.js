// this_file: tests/meta-billing.test.js
// Meta ads payment activity through a fake page. Synthetic ids, numbers and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { metaActivityUrl, projectMetaRow } = await import(
	"../lib/meta-billing.js"
);
await import("../vexy-meta.js");
const list = definitions.get("vexy-meta/invoices");
const tx = (n, extra = {}) => ({
	transaction: `111-${n}`,
	date: `Jan ${n}, 2099`,
	amount: "€60.00",
	status: "Paid",
	number: `FBADS-000-${n}`,
	...extra,
});

/** A fake page: `batches` are the row lists shown after each "See more"; `moreAfter` says
 * whether the button is still offered after the last batch. */
function fakePage({ batches, moreAfter = false, auth = false }) {
	const visited = [];
	let shown = 0;
	return {
		visited,
		async goto(url) {
			visited.push(url);
		},
		async wait() {},
		async evaluate(fn) {
			if (fn.name === "readMetaActivity") {
				if (auth) return { auth: true };
				const last = shown >= batches.length - 1;
				return {
					rows: batches.slice(0, shown + 1).flat(),
					more: !last || moreAfter,
				};
			}
			if (fn.name === "clickMetaMore") {
				if (shown < batches.length - 1) shown += 1;
				else moreAfter = false;
				return { ok: true };
			}
			throw new Error(`unexpected callback ${fn.name}`);
		},
	};
}

test('"See more" is followed until it is gone; rows come newest first', async () => {
	const page = fakePage({ batches: [[tx(1), tx(2)], [tx(3)]] });
	const rows = await list.func(page, {
		account: "12345",
		business: "67890",
		months: 12,
	});
	expect(rows.map((r) => r.number)).toEqual([
		"FBADS-000-3",
		"FBADS-000-2",
		"FBADS-000-1",
	]);
	expect(rows[0]).toEqual({
		number: "FBADS-000-3",
		date: "2099-01-03",
		amount: 60,
		currency: "EUR",
		status: "Paid",
		transaction: "111-3",
		number_missing: false,
	});
	expect(page.visited[0]).toStartWith(
		"https://business.facebook.com/latest/billing_hub/payment_activity/?business_id=67890&asset_id=12345&payment_account_id=12345&date=",
	);
});

test("a button that vanishes without new rows ends the list; one that stays is an error", async () => {
	expect(
		(
			await list.func(fakePage({ batches: [[tx(1)]], moreAfter: true }), {
				account: "12345",
			})
		).length,
	).toBe(1);
	const stuck = fakePage({ batches: [[tx(1)]] });
	stuck.evaluate = async (fn) =>
		fn.name === "readMetaActivity"
			? { rows: [tx(1)], more: true }
			: { ok: true };
	await expect(list.func(stuck, { account: "12345" })).rejects.toThrow(
		"added no Meta transactions",
	);
});

test("the window starts on the first of the earliest month", () => {
	const url = metaActivityUrl("12345", 2, new Date(Date.UTC(2099, 2, 15, 12)));
	const [start, end] = new URL(url).searchParams
		.get("date")
		.split("_")
		.map(Number);
	expect(new Date(start * 1000).toISOString()).toBe("2099-02-01T00:00:00.000Z");
	expect(new Date(end * 1000).toISOString()).toBe("2099-03-15T12:00:00.000Z");
	expect(url).not.toContain("business_id");
});

test("bad arguments, sign-in, empty lists and malformed rows fail with typed errors", async () => {
	for (const args of [
		{},
		{ account: "abc" },
		{ account: "12345", months: 0 },
		{ account: "12345", business: "x" },
	]) {
		await expect(
			list.func(fakePage({ batches: [[tx(1)]] }), args),
		).rejects.toThrow("--");
	}
	await expect(
		list.func(fakePage({ batches: [[]], auth: true }), { account: "12345" }),
	).rejects.toMatchObject({ hint: expect.stringContaining("Please sign in") });
	await expect(
		list.func(fakePage({ batches: [[]] }), { account: "12345" }),
	).rejects.toThrow();
	const none = fakePage({ batches: [[]] });
	none.evaluate = async () => ({ empty: true });
	await expect(list.func(none, { account: "12345" })).rejects.toThrow();
	expect(() => projectMetaRow(tx(1, { amount: "n/a" }))).toThrow("lacks");
	expect(projectMetaRow(tx(1, { number: "—" }))).toMatchObject({
		number: "111-1",
		number_missing: true,
	});
	expect(projectMetaRow(tx(1, { number: "FBADS-000-1\nInfo" }))).toMatchObject({
		number: "FBADS-000-1",
		number_missing: false,
	});
	await expect(
		list.func(fakePage({ batches: [[tx(1), tx(1)]] }), { account: "12345" }),
	).rejects.toThrow("share a transaction id");
	const dead = fakePage({ batches: [[tx(1)], [tx(2)]] });
	dead.evaluate = async (fn) =>
		fn.name === "readMetaActivity"
			? { rows: [tx(1)], more: true }
			: { ok: false };
	await expect(list.func(dead, { account: "12345" })).rejects.toThrow(
		"could not be clicked",
	);
	const changed = fakePage({ batches: [[tx(1)]] });
	changed.evaluate = async () => ({
		error: "The Meta payment activity table changed its columns.",
	});
	await expect(list.func(changed, { account: "12345" })).rejects.toThrow(
		"changed its columns",
	);
});

test("the command is a read", () => expect(list.access).toBe("read"));

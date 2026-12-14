// this_file: lib/meta-billing.js
// Meta ads invoices: Billing & payments → Payment activity of one ad account, opened by
// address (asset_id, payment_account_id and a date window as Unix seconds). The table shows
// transaction id, date, amount, payment method, status and the VAT invoice id, 10 rows at a
// time behind a "See more" button. The ad account id is passed at run time (--account); it
// is never stored here. The payment-method column (it shows a masked e-mail) is not output.
// Read-only: the only click is "See more". List only.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { toIsoDate } from "./dates.js";
import { parseMoney } from "./money.js";

export const META = {
	host: "business.facebook.com",
	base: "https://business.facebook.com/latest/billing_hub/payment_activity/",
};
export const DEFAULT_MONTHS = 12;
const MAX_MONTHS = 36;
const POLLS = 25;
const MAX_MORE = 60;
const EMPTY_READS = 5;

/** Payment-activity address for `account` from the first day `months - 1` months back to now. */
export function metaActivityUrl(account, months, now, business = "") {
	const start = new Date(now);
	start.setUTCDate(1);
	start.setUTCMonth(start.getUTCMonth() - (months - 1));
	start.setUTCHours(0, 0, 0, 0);
	const window = `${Math.floor(start.getTime() / 1000)}_${Math.floor(now.getTime() / 1000)}`;
	const owner = business ? `business_id=${business}&` : "";
	return `${META.base}?${owner}asset_id=${account}&payment_account_id=${account}&date=${window}`;
}

/** Browser callback: the transaction rows and whether "See more" is offered. */
export function readMetaActivity() {
	if (
		location.host !== "business.facebook.com" ||
		/\/login/.test(location.pathname)
	)
		return { auth: true };
	const table = [...document.querySelectorAll("table")].find(
		(t) =>
			/VAT invoice ID/i.test(t.innerText) &&
			/Transaction ID/i.test(t.innerText),
	);
	if (!table)
		return /No transactions/.test(document.body.innerText)
			? { empty: true }
			: { pending: true };
	// Columns are found by header text, so a new column cannot shift the masked payment-method
	// column into an output field.
	const headers = [...table.querySelectorAll("thead th")].map((th) =>
		th.innerText
			.replace(/\u200b/g, "")
			.trim()
			.toLowerCase(),
	);
	const column = (name) => headers.findIndex((h) => h.startsWith(name));
	const at = {
		transaction: column("transaction id"),
		date: column("date"),
		amount: column("amount"),
		status: column("payment status"),
		number: column("vat invoice id"),
	};
	if (Object.values(at).some((index) => index < 0))
		return { error: "The Meta payment activity table changed its columns." };
	const rows = [...table.querySelectorAll("tbody tr")].map((row) => {
		const cells = [...row.querySelectorAll("td")].map((cell) =>
			cell.innerText.trim(),
		);
		return {
			transaction: cells[at.transaction] || "",
			date: cells[at.date] || "",
			amount: cells[at.amount] || "",
			status: (cells[at.status] || "").split("\n")[0].trim(),
			number: cells[at.number] || "",
		};
	});
	const more = [...document.querySelectorAll("button,[role=button]")].some(
		(b) => b.innerText.trim() === "See more",
	);
	return { rows, more };
}

/** Browser callback: click "See more" once. */
export function clickMetaMore() {
	const more = [...document.querySelectorAll("button,[role=button]")].find(
		(b) => b.innerText.trim() === "See more",
	);
	if (!more) return { ok: false };
	// A plain click() is not taken; the button must be in view and get the full pointer sequence.
	more.scrollIntoView({ block: "center" });
	for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
		more.dispatchEvent(
			new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, {
				bubbles: true,
				cancelable: true,
				button: 0,
				view: window,
			}),
		);
	}
	more.click();
	return { ok: true };
}

/** One transaction as a row; missing fields fail loudly. A row without a VAT invoice id keeps
 * its transaction id and is marked `number_missing`. */
export function projectMetaRow(row) {
	const date = toIsoDate(row.date);
	const money = parseMoney(row.amount);
	if (!row.transaction || !date || !money) {
		throw new CommandExecutionError(
			"A Meta transaction lacks an id, date or amount.",
		);
	}
	const invoice = /\bFBADS-[\w-]+/i.exec(row.number)?.[0];
	return {
		number: invoice || row.transaction,
		date,
		amount: money.amount,
		currency: money.currency,
		status: row.status,
		transaction: row.transaction,
		number_missing: !invoice,
	};
}

async function read(page) {
	let empties = 0;
	for (let attempt = 0; attempt < POLLS; attempt += 1) {
		const state = await page.evaluate(readMetaActivity);
		if (!state || state.auth)
			throw new AuthRequiredError(
				META.host,
				undefined,
				`Please sign in at ${META.base}`,
			);
		if (state.error) throw new CommandExecutionError(state.error);
		// "No transactions" can flash while the table loads; believe it only when it holds.
		empties = state.empty ? empties + 1 : 0;
		if (empties >= EMPTY_READS) return { rows: [], more: false };
		if (!state.pending && !state.empty) return state;
		await page.wait({ time: 1 });
	}
	throw new CommandExecutionError(
		"The Meta payment activity table did not load.",
	);
}

/** Every transaction of one ad account in the last `months` months. */
export async function listMetaInvoices(page, args = {}) {
	const account = String(args.account ?? "").trim();
	if (!/^\d{5,25}$/.test(account))
		throw new ArgumentError("--account must be the numeric ad account id.");
	const business = String(args.business ?? "").trim();
	if (business && !/^\d{5,25}$/.test(business))
		throw new ArgumentError("--business must be the numeric business id.");
	const months = Number(args.months ?? DEFAULT_MONTHS);
	if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS) {
		throw new ArgumentError(
			`--months must be a whole number from 1 to ${MAX_MONTHS}.`,
		);
	}
	await page.goto(metaActivityUrl(account, months, new Date(), business));
	let state = await read(page);
	for (let round = 0; state.more; round += 1) {
		if (round >= MAX_MORE)
			throw new CommandExecutionError("The Meta payment activity did not end.");
		const before = state.rows.length;
		if (!(await page.evaluate(clickMetaMore))?.ok)
			throw new CommandExecutionError(
				'The Meta "See more" button could not be clicked.',
			);
		for (let attempt = 0; attempt < POLLS; attempt += 1) {
			await page.wait({ time: 1 });
			state = await read(page);
			if (state.rows.length > before) break;
		}
		// Meta offers "See more" even when the window holds no more rows; the button then just
		// disappears. Rows that do not grow while the button stays mean the load failed.
		if (state.rows.length <= before && state.more)
			throw new CommandExecutionError('"See more" added no Meta transactions.');
	}
	const rows = state.rows.map(projectMetaRow);
	if (new Set(rows.map((row) => row.transaction)).size !== rows.length) {
		throw new CommandExecutionError("Two Meta rows share a transaction id.");
	}
	if (!rows.length) throw new EmptyResultError("vexy-meta invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

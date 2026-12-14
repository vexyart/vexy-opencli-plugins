// this_file: lib/cerebras-billing.js
// Cerebras Cloud invoices: Billing → Payment shows an "Invoice history" table (date, status,
// amounts, a View button). View opens a details dialog that links the Stripe-hosted invoice;
// the hosted page gives the invoice number. Read-only: the only click is View, and the
// page reloads between rows. List only.
import {
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { parseMoney } from "./money.js";
import { hostedInvoiceDetails } from "./stripe-hosted.js";

export const CEREBRAS = {
	host: "cloud.cerebras.ai",
	start: "https://cloud.cerebras.ai/",
};
const SETTLE_POLLS = 20;
const DIALOG_POLLS = 40;
const HYDRATE_SECONDS = 6;

/** Browser callback: the organisation id from the console address, or a sign-in marker. */
export function readCerebrasOrg() {
	if (location.host !== "cloud.cerebras.ai") return { auth: true };
	if (/\/(login|sign-?in)(\/|$)/i.test(location.pathname))
		return { auth: true };
	const org = /^\/platform\/(org_[A-Za-z0-9]+)(?:\/|$)/.exec(
		location.pathname,
	)?.[1];
	return org ? { org } : { pending: true };
}

/** Browser callback: the invoice history rows (date, status, paid), or a pending marker. */
export function readCerebrasTable() {
	if (location.host !== "cloud.cerebras.ai") return { auth: true };
	const table = [...document.querySelectorAll("table")].find(
		(t) => /AMOUNT PAID/i.test(t.innerText) && /DATE/i.test(t.innerText),
	);
	if (!table || !table.querySelector("tbody tr")) return { pending: true };
	return {
		rows: [...table.querySelectorAll("tbody tr")].map((row) => {
			const cells = [...row.querySelectorAll("td")].map((cell) =>
				cell.innerText.trim(),
			);
			return {
				date: cells[0] || "",
				status: cells[1] || "",
				paid: cells[3] || "",
			};
		}),
	};
}

/** Browser callback: `open` clicks row `index`'s View button; `link` returns the Stripe-hosted
 * link of the newest open invoice dialog. */
export function cerebrasDialog(action, index) {
	const dialogs = [...document.querySelectorAll("[role=dialog]")].filter((d) =>
		/Invoice\s+Details/.test(d.innerText),
	);
	if (action === "open") {
		const table = [...document.querySelectorAll("table")].find((t) =>
			/AMOUNT PAID/i.test(t.innerText),
		);
		const button = table
			?.querySelectorAll("tbody tr")
			[index]?.querySelector("button");
		if (!button || dialogs.length) return { ok: false };
		// A plain click() did not open the dialog in a background tab; the full pointer sequence does.
		for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
			button.dispatchEvent(
				new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, {
					bubbles: true,
					cancelable: true,
					button: 0,
				}),
			);
		}
		button.click();
		return {
			ok: true,
			date: button.closest("tr").querySelector("td")?.innerText.trim() || "",
		};
	}
	const dialog = dialogs.at(-1);
	const href = dialog
		? [...dialog.querySelectorAll("a[href]")]
				.map((a) => a.href)
				.find((h) => /^https:\/\/invoice\.stripe\.com\//.test(h))
		: "";
	return { href: href || "" };
}

/** Stripe-hosted link of history row `index`. The page is reloaded for every row, because
 * the dialogs stack and do not close reliably. */
async function rowLink(page, url, index, expectedDate) {
	// A distinct query forces a real reload; the same address would keep the open dialog.
	await page.goto(`${url}?row=${index + 1}`);
	await poll(page, readCerebrasTable);
	await page.wait({ time: HYDRATE_SECONDS });
	const opened = await page.evaluate(cerebrasDialog, "open", index);
	if (!opened?.ok)
		throw new CommandExecutionError(
			`The View button of Cerebras invoice row ${index + 1} could not be opened.`,
		);
	// The table is read once and each row re-found by position after a reload; a shift would
	// pair one row's amount with another's invoice, so the clicked row must show the same date.
	if (opened.date !== expectedDate)
		throw new CommandExecutionError(
			`Cerebras invoice row ${index + 1} moved between reloads.`,
		);
	for (let attempt = 0; attempt < DIALOG_POLLS; attempt += 1) {
		await page.wait({ time: 0.5 });
		const href = (await page.evaluate(cerebrasDialog, "link"))?.href;
		if (href) return href;
	}
	throw new CommandExecutionError(
		`The dialog of Cerebras invoice row ${index + 1} showed no Stripe link.`,
	);
}

/** One history row (before the hosted page) as a partial row; missing fields fail loudly. */
export function projectCerebrasRow(row) {
	const date = /^(\d{4}-\d{2}-\d{2})\b/.exec(row.date || "")?.[1];
	const money = parseMoney(row.paid);
	if (!date || !money || !row.href) {
		throw new CommandExecutionError(
			"A Cerebras invoice row lacks a date, paid amount or Stripe invoice link.",
		);
	}
	return {
		date,
		amount: money.amount,
		currency: money.currency,
		status: row.status,
		href: row.href,
	};
}

async function poll(page, read) {
	for (let attempt = 0; attempt < SETTLE_POLLS; attempt += 1) {
		const state = await page.evaluate(read);
		if (!state || state.auth)
			throw new AuthRequiredError(
				CEREBRAS.host,
				undefined,
				`Please sign in at ${CEREBRAS.start}`,
			);
		if (!state.pending) return state;
		await page.wait({ time: 1 });
	}
	throw new CommandExecutionError(
		"The Cerebras console did not show its invoice history.",
	);
}

/** Every invoice in the organisation's Cerebras invoice history. */
export async function listCerebrasInvoices(page) {
	await page.goto(CEREBRAS.start);
	const { org } = await poll(page, readCerebrasOrg);
	const url = `https://cloud.cerebras.ai/platform/${org}/billing/payment`;
	await page.goto(url);
	const { rows } = await poll(page, readCerebrasTable);
	const partial = [];
	for (let index = 0; index < rows.length; index += 1) {
		partial.push(
			projectCerebrasRow({
				...rows[index],
				href: await rowLink(page, url, index, rows[index].date),
			}),
		);
	}
	if (new Set(partial.map((row) => row.href)).size !== partial.length) {
		throw new CommandExecutionError(
			"Two Cerebras invoice rows showed the same Stripe link.",
		);
	}
	if (!partial.length) throw new EmptyResultError("vexy-cerebras invoices");
	const out = [];
	for (const row of partial) {
		const details = await hostedInvoiceDetails(page, row.href);
		if (!details.number)
			throw new CommandExecutionError(
				"A Stripe-hosted invoice page showed no number.",
			);
		out.push({
			number: details.number,
			date: row.date,
			amount: row.amount,
			currency: row.currency,
			status: row.status,
		});
	}
	return out.sort((a, b) => b.date.localeCompare(a.date));
}

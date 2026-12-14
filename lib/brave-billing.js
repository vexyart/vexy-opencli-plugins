// this_file: lib/brave-billing.js
// Brave Search API invoices: the dashboard's Invoices page (/app/invoicing) lists Stripe
// invoices in a table (date, type, status, total, View/PDF links) with a page-size filter
// and a Next button. The reader sets the page size to 100 through the page's own filter form,
// reads every page, and takes each number from the Stripe-hosted invoice page. Read-only:
// the form only filters the list. List only.
import {
	AuthRequiredError,
	CommandExecutionError,
} from "@jackwener/opencli/errors";
import { toIsoDate } from "./dates.js";
import { parseMoney } from "./money.js";
import { hostedInvoiceDetails } from "./stripe-hosted.js";

export const BRAVE = {
	host: "api-dashboard.search.brave.com",
	start: "https://api-dashboard.search.brave.com/app/invoicing",
};
const POLLS = 20;
const MAX_PAGES = 30;
const HYDRATE_SECONDS = 4;

/** Browser callback: the visible invoice rows and whether a usable Next button exists. */
export function readBraveInvoices() {
	if (
		location.host !== "api-dashboard.search.brave.com" ||
		/\/(login|sign-?in)(\/|$)/i.test(location.pathname)
	)
		return { auth: true };
	const table = [...document.querySelectorAll("table")].find(
		(t) => /DOCUMENTS/i.test(t.innerText) && /TOTAL/i.test(t.innerText),
	);
	if (!table) return { pending: true };
	const rows = [...table.querySelectorAll("tbody tr")].map((row) => {
		const cells = [...row.querySelectorAll("td")].map((cell) =>
			cell.innerText.trim(),
		);
		const href =
			[...row.querySelectorAll("a[href]")]
				.map((a) => a.href)
				.find((h) => /^https:\/\/invoice\.stripe\.com\//.test(h)) || "";
		return {
			date: cells[1] || "",
			type: cells[2] || "",
			status: cells[3] || "",
			total: cells[4] || "",
			href,
		};
	});
	const next = [...document.querySelectorAll("button")].find(
		(b) => b.innerText.trim() === "Next",
	);
	return {
		rows,
		next: Boolean(next && !next.disabled),
		first: rows[0]?.href || "",
	};
}

/** Browser callback: `limit` sets the filter form's page size to 100 and submits it; `next` clicks Next. */
export function braveControl(action) {
	if (action === "limit") {
		const form = [...document.querySelectorAll("form")].find(
			(f) => f.elements.limit?.options,
		);
		if (
			!form ||
			![...form.elements.limit.options].some((o) => o.value === "100")
		)
			return { ok: false };
		form.elements.limit.value = "100";
		form.elements.limit.dispatchEvent(new Event("change", { bubbles: true }));
		form.requestSubmit();
		return { ok: true };
	}
	const next = [...document.querySelectorAll("button")].find(
		(b) => b.innerText.trim() === "Next",
	);
	if (!next || next.disabled) return { ok: false };
	next.click();
	return { ok: true };
}

/** One table row as a partial row; missing fields fail loudly. */
export function projectBraveRow(row) {
	const date = toIsoDate(row.date);
	const money = parseMoney(row.total);
	if (!date || !money || !row.href)
		throw new CommandExecutionError(
			"A Brave invoice row lacks a date, total or Stripe invoice link.",
		);
	return {
		date,
		amount: money.amount,
		currency: money.currency,
		type: row.type,
		status: row.status,
		href: row.href,
	};
}

/** Poll until the table shows rows whose first link differs from `previous`. */
async function settle(page, previous) {
	for (let attempt = 0; attempt < POLLS; attempt += 1) {
		const state = await page.evaluate(readBraveInvoices);
		if (!state || state.auth)
			throw new AuthRequiredError(
				BRAVE.host,
				undefined,
				`Please sign in at ${BRAVE.start}`,
			);
		if (!state.pending && state.rows.length && state.first !== previous)
			return state;
		await page.wait({ time: 1 });
	}
	throw new CommandExecutionError("The Brave invoice table did not load.");
}

/** Every invoice on the Brave Search API Invoices page. */
export async function listBraveInvoices(page) {
	await page.goto(BRAVE.start);
	let state = await settle(page, null);
	if (state.next) {
		// More than one page: raise the page size to 100 first. While the filtered list loads, the
		// old rows show without a Next button, so only a longer table proves the filter took.
		await page.wait({ time: HYDRATE_SECONDS }); // the filter form submits through the app only once it has loaded
		if ((await page.evaluate(braveControl, "limit"))?.ok) {
			const before = state.rows.length;
			for (
				let attempt = 0;
				attempt < POLLS && state.rows.length <= before;
				attempt += 1
			) {
				await page.wait({ time: 1 });
				state = await settle(page, null);
			}
			if (state.rows.length <= before)
				throw new CommandExecutionError(
					"The Brave invoice filter did not widen the list.",
				);
			await page.wait({ time: 1 });
			state = await settle(page, null); // one more read, so a late Next button is seen
		}
	}
	const byHref = new Map();
	for (let index = 0; ; index += 1) {
		if (index >= MAX_PAGES)
			throw new CommandExecutionError("The Brave invoice pages did not end.");
		const onPage = state.rows.map(projectBraveRow);
		if (new Set(onPage.map((row) => row.href)).size !== onPage.length) {
			throw new CommandExecutionError(
				"Two Brave invoice rows on one page share a Stripe link.",
			);
		}
		for (const row of onPage)
			if (!byHref.has(row.href)) byHref.set(row.href, row);
		if (!state.next) break;
		if (!(await page.evaluate(braveControl, "next"))?.ok)
			throw new CommandExecutionError(
				"The Brave Next button could not be clicked.",
			);
		await settle(page, state.first);
		await page.wait({ time: 1 });
		state = await settle(page, null); // re-read once the page has settled, so its Next button is current
	}
	const out = [];
	for (const row of byHref.values()) {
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
			type: row.type,
			status: row.status,
		});
	}
	return out.sort((a, b) => b.date.localeCompare(a.date));
}

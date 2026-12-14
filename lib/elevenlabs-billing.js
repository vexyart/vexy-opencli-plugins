// this_file: lib/elevenlabs-billing.js
// ElevenLabs billing: the in-app invoice table (/app/subscription/invoices: Invoice
// ID, Creation Date, Status, Amount, each ID linking to its Stripe-hosted invoice)
// and the credit counter of the billing dialog. Read-only; the PDF comes from
// Stripe's own PDF route for a listed invoice. Dates of the current year are shown
// without the year ("Nov 12, 5:34 PM"), so the reader adds the page clock's year
// and refuses a date that would then lie in the future.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { toIsoDate } from "./dates.js";
import { fetchPdfFromNode } from "./download.js";
import { invoiceInput } from "./invoice-input.js";
import { parseMoney } from "./money.js";
import { isStripeInvoiceUrl, toStripePdfUrl } from "./stripe.js";

export const ELEVENLABS = {
	host: "elevenlabs.io",
	invoices: "https://elevenlabs.io/app/subscription/invoices",
	// The query opens the billing dialog itself; nothing in it is clicked.
	billing: "https://elevenlabs.io/app/subscription?manage-subscription=true",
	headers: ["INVOICE ID", "CREATION DATE", "STATUS", "AMOUNT"],
};
const STRIPE_DOWNLOAD_HOSTS = ["pay.stripe.com"];
const SETTLE_MS = 15000;
const POLL_MS = 500;
const STABLE_EMPTY_READS = 6;

/** Browser callback: sign-in state, the invoice table and the page clock. */
export function readElevenLabsInvoicePage() {
	const text = (node) => (node?.textContent || "").replace(/\s+/g, " ").trim();
	const table = [...document.querySelectorAll("table")].find((candidate) =>
		[...candidate.querySelectorAll("th")].some((th) =>
			/invoice id/i.test(text(th)),
		),
	);
	const headers = table
		? [...table.querySelectorAll("thead th")].map((th) =>
				text(th).toUpperCase(),
			)
		: [];
	const rows = table
		? [...table.querySelectorAll("tbody tr")].map((row) => ({
				cells: [...row.querySelectorAll(":scope > td")].map(text),
				links: [...row.querySelectorAll("a[href]")].map(
					(anchor) => anchor.href,
				),
			}))
		: [];
	return {
		host: location.host,
		path: location.pathname,
		login:
			Boolean(document.querySelector("input[type=password]")) ||
			/\/(?:sign-?in|login|auth)(?:\/|$)/i.test(location.pathname),
		headers,
		rows,
		// Both from the local clock, as the page renders its dates.
		year: new Date().getFullYear(),
		today: (() => {
			const now = new Date();
			return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
		})(),
	};
}

/**
 * "Dec 3, 2025, 4:10 PM" as an ISO date; "Nov 12, 5:34 PM" (recent, shown without
 * a year) gets this year, or last year when that would lie after `today`.
 */
export function elevenLabsDate(value, year, today) {
	const text = (value || "").trim().replace(/\s+/g, " ");
	const withYear = toIsoDate(text);
	if (withYear) return withYear;
	const short = /^([A-Za-z]{3,9}) (\d{1,2}),? \d{1,2}:\d{2} ?[AP]M$/i.exec(
		text,
	);
	if (!short) return null;
	const thisYear = toIsoDate(`${short[1]} ${short[2]}, ${year}`);
	return thisYear && today && thisYear > today
		? toIsoDate(`${short[1]} ${short[2]}, ${year - 1}`)
		: thisYear;
}

/** Project the table; changed columns or a row without its fields fail loudly. */
export function projectElevenLabs(state) {
	const index = ELEVENLABS.headers.map((label) => state.headers.indexOf(label));
	if (index.some((position) => position < 0)) {
		throw new CommandExecutionError(
			"The ElevenLabs invoice table changed its columns.",
		);
	}
	const [number, created, status, total] = index;
	return state.rows.map((row) => {
		const iso = elevenLabsDate(row.cells[created], state.year, state.today);
		const money = parseMoney(row.cells[total]);
		const link = row.links.find((href) => isStripeInvoiceUrl(href));
		if (!row.cells[number] || !iso || !money || !link) {
			throw new CommandExecutionError(
				"An ElevenLabs invoice row lacks an ID, date, amount or Stripe link.",
			);
		}
		if (iso > state.today)
			throw new CommandExecutionError(
				"An ElevenLabs invoice date lies in the future.",
			);
		return {
			number: row.cells[number],
			date: iso,
			amount: money.amount,
			currency: money.currency,
			status: row.cells[status],
			pdf_url: toStripePdfUrl(link),
		};
	});
}

function assertSignedIn(state) {
	if (!state || state.login || state.host !== ELEVENLABS.host) {
		throw new AuthRequiredError(
			ELEVENLABS.host,
			undefined,
			`Please sign in at ${ELEVENLABS.invoices}`,
		);
	}
}

/**
 * Re-read the SPA until `ready(state)` holds or the deadline passes. A state that
 * `settledEmpty` calls final (a rendered table without rows) ends the wait after a
 * few identical reads instead of the whole deadline.
 */
async function settle(page, read, ready, settledEmpty = () => false) {
	const deadline = Date.now() + SETTLE_MS;
	let state = await page.evaluate(read);
	assertSignedIn(state);
	let empties = 0;
	while (
		!ready(state) &&
		Date.now() < deadline &&
		empties < STABLE_EMPTY_READS
	) {
		empties = settledEmpty(state) ? empties + 1 : 0;
		await page.wait({ time: POLL_MS / 1000 });
		state = await page.evaluate(read);
		assertSignedIn(state);
	}
	return state;
}

/** Every invoice of the ElevenLabs workspace (the page lists them all at once). */
export async function listElevenLabsInvoices(page) {
	await page.goto(ELEVENLABS.invoices);
	const state = await settle(
		page,
		readElevenLabsInvoicePage,
		(found) => found.rows.length > 0,
		(found) => found.headers.length > 0,
	);
	const rows = projectElevenLabs(state);
	if (!rows.length) throw new EmptyResultError("vexy-elevenlabs invoices");
	return rows;
}

/** Save one listed invoice PDF, chosen by invoice ID or by its listed URL. */
export async function downloadElevenLabsInvoice(page, args) {
	const { url, number } = invoiceInput(args);
	const invoices = await listElevenLabsInvoices(page);
	const match = invoices.find((invoice) =>
		number
			? invoice.number === String(number)
			: invoice.pdf_url === toStripePdfUrl(url),
	);
	if (!match)
		throw new ArgumentError(
			"That invoice is not in the ElevenLabs invoice list.",
		);
	return [
		await fetchPdfFromNode(match.pdf_url, args.out, STRIPE_DOWNLOAD_HOSTS),
	];
}

/** Browser callback: the text after the "Credits remaining" label of the billing dialog. */
export function readElevenLabsCredits() {
	const lines = (document.querySelector("[role=dialog]")?.innerText || "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	const at = lines.findIndex((line) => /^credits remaining$/i.test(line));
	return {
		host: location.host,
		path: location.pathname,
		login: Boolean(document.querySelector("input[type=password]")),
		value: at >= 0 ? lines[at + 1] || "" : "",
	};
}

/** "123,456 credits / 500,000 credits" as numbers; anything else is null. */
export function parseCredits(value) {
	const match = /^([\d,.\s]+) credits \/ ([\d,.\s]+) credits$/i.exec(
		(value || "").trim(),
	);
	if (!match) return null;
	const number = (part) => {
		// Thousands may be grouped with commas, dots or spaces; credits have no fraction.
		const digits = part.replace(/[\s,.]/g, "");
		return /^\d+$/.test(digits) ? Number(digits) : null;
	};
	const [balance, quota] = [number(match[1]), number(match[2])];
	return balance === null || quota === null
		? null
		: { balance, unit: "credits", quota };
}

export async function readElevenLabsBalance(page) {
	await page.goto(ELEVENLABS.billing);
	const state = await settle(page, readElevenLabsCredits, (found) =>
		Boolean(found.value),
	);
	const credits = parseCredits(state.value);
	if (!credits)
		throw new EmptyResultError(
			"vexy-elevenlabs credits",
			"The credit counter was not found.",
		);
	return [credits];
}

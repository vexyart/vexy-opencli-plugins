// this_file: lib/huggingface-billing.js
// Hugging Face invoices: /settings/billing/invoices is a table (Month, Status,
// Amount) paged by ?usage-p=N; every issued invoice links to its Stripe-hosted
// page, which gives its number and date. Read-only.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { fetchPdfFromNode } from "./download.js";
import { invoiceInput } from "./invoice-input.js";
import { parseMoney } from "./money.js";
import { isStripeInvoiceUrl, toStripePdfUrl } from "./stripe.js";
import { hostedInvoiceDetails } from "./stripe-hosted.js";

export const HUGGINGFACE = {
	host: "huggingface.co",
	invoices: "https://huggingface.co/settings/billing/invoices",
	signIn: "https://huggingface.co/login",
};
const STRIPE_DOWNLOAD_HOSTS = ["pay.stripe.com"];
const MAX_PAGES = 50;

/** Browser callback: sign-in state, the invoice rows and the next page link. */
export function readHuggingFaceInvoicePage() {
	const text = (node) => (node?.textContent || "").replace(/\s+/g, " ").trim();
	const table = [...document.querySelectorAll("table")].find((candidate) =>
		/month/i.test(text(candidate.querySelector("th"))),
	);
	const headers = table
		? [...table.querySelectorAll("thead th")].map((th) =>
				text(th).toUpperCase(),
			)
		: [];
	const rows = table
		? [...table.querySelectorAll("tbody tr")].map((row) => ({
				cells: [...row.querySelectorAll(":scope > td")].map(text),
				link: row.querySelector('a[href*="invoice.stripe.com"]')?.href ?? "",
			}))
		: [];
	const next = [...document.querySelectorAll("a[href]")].find(
		(anchor) => text(anchor) === "Next",
	);
	return {
		host: location.host,
		path: location.pathname,
		login:
			Boolean(document.querySelector("input[type=password]")) ||
			location.pathname.startsWith("/login"),
		headers,
		rows,
		next: next ? new URL(next.getAttribute("href"), location.href).href : "",
	};
}

/** Issued invoices of one page; an "Upcoming" row is not an invoice yet. */
export function projectHuggingFacePage(state) {
	const [status, amount] = ["STATUS", "AMOUNT"].map((label) =>
		state.headers.indexOf(label),
	);
	if (status < 0 || amount < 0 || state.headers.indexOf("MONTH") < 0) {
		throw new CommandExecutionError(
			"The Hugging Face invoice table changed its columns.",
		);
	}
	const issued = [];
	let unlinked = 0;
	for (const row of state.rows) {
		if (/^upcoming$/i.test(row.cells[status] || "")) continue;
		if (!isStripeInvoiceUrl(row.link)) {
			unlinked += 1;
			continue;
		}
		const money = parseMoney(row.cells[amount]);
		if (!money)
			throw new CommandExecutionError(
				"A Hugging Face invoice row lacks an amount.",
			);
		issued.push({
			href: row.link,
			amount: money.amount,
			currency: money.currency,
			status: row.cells[status],
		});
	}
	return { issued, unlinked };
}

/** Every issued Hugging Face invoice with its Stripe number and date. */
export async function listHuggingFaceInvoices(page) {
	let url = HUGGINGFACE.invoices;
	const rows = new Map();
	const seen = new Set();
	let unlinked = 0;
	for (let index = 0; url; index += 1) {
		if (index >= MAX_PAGES || seen.has(url))
			throw new CommandExecutionError("The Hugging Face invoice pages repeat.");
		seen.add(url);
		await page.goto(url);
		const state = await page.evaluate(readHuggingFaceInvoicePage);
		if (!state || state.login || state.host !== HUGGINGFACE.host) {
			throw new AuthRequiredError(
				HUGGINGFACE.host,
				undefined,
				`Please sign in at ${HUGGINGFACE.signIn}`,
			);
		}
		const projected = projectHuggingFacePage(state);
		unlinked += projected.unlinked;
		for (const row of projected.issued)
			if (!rows.has(row.href)) rows.set(row.href, row);
		if (!state.next && index === 0 && state.rows.length >= 10) {
			console.warn(
				"The first Hugging Face invoice page is full but shows no next-page link; older invoices may be missing.",
			);
		}
		const next = state.next ? new URL(state.next) : null;
		url =
			next &&
			next.host === HUGGINGFACE.host &&
			next.pathname === new URL(HUGGINGFACE.invoices).pathname &&
			!seen.has(next.href)
				? next.href
				: "";
	}
	if (unlinked)
		console.warn(
			`Skipped ${unlinked} Hugging Face row(s) without a Stripe invoice link.`,
		);
	if (!rows.size) throw new EmptyResultError("vexy-huggingface invoices");
	const out = [];
	for (const row of rows.values()) {
		const details = await hostedInvoiceDetails(page, row.href);
		if (!details.number)
			throw new CommandExecutionError(
				"A Stripe-hosted invoice page showed no number.",
			);
		out.push({
			number: details.number,
			date: details.date,
			amount: row.amount,
			currency: row.currency,
			status: row.status,
			pdf_url: toStripePdfUrl(row.href),
		});
	}
	return out;
}

/** Save one listed invoice PDF, chosen by number or by its listed URL. */
export async function downloadHuggingFaceInvoice(page, args) {
	const { url, number } = invoiceInput(args);
	const invoices = await listHuggingFaceInvoices(page);
	const match = invoices.find((invoice) =>
		number
			? invoice.number === String(number)
			: invoice.pdf_url === toStripePdfUrl(url),
	);
	if (!match)
		throw new ArgumentError(
			"That invoice is not in the Hugging Face invoice list.",
		);
	return [
		await fetchPdfFromNode(match.pdf_url, args.out, STRIPE_DOWNLOAD_HOSTS),
	];
}

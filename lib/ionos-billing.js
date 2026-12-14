// this_file: lib/ionos-billing.js
// IONOS customer-account invoices: a server-rendered table (date, total with
// document type, service, invoice number, download link) paged by a "next page"
// link. Read-only; the PDF comes from the row's own same-origin download link.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { fetchPdfInPage } from "./download.js";
import { invoiceInput } from "./invoice-input.js";
import { parseMoney } from "./money.js";

export const IONOS = {
	start: "https://my.ionos.com/account/billing/invoices",
	host: "my.ionos.com",
	loginHosts: ["login.ionos.com"],
	download: /^\/account\/billing\/invoices\/download\?ref=[\w%.-]+$/,
};
const MAX_PAGES = 100;

/** Browser callback: the invoice table of the current page and its next-page link. */
export function readIonosPage() {
	const text = (node) => (node?.textContent || "").replace(/\s+/g, " ").trim();
	const visible = (cell) =>
		text(cell.querySelector('p[aria-hidden="true"]') || cell);
	const tables = [...document.querySelectorAll("table")];
	const table = tables.find((candidate) =>
		[...candidate.querySelectorAll("th")].some((th) =>
			/invoice number/i.test(text(th)),
		),
	);
	const headers = table
		? [...table.querySelectorAll("thead th, tr:first-child th")].map((th) =>
				text(th).toUpperCase(),
			)
		: [];
	const rows = table
		? [...table.querySelectorAll("tbody tr")].map((row) => {
				const cells = [...row.querySelectorAll(":scope > td")];
				const total = cells.map((cell) =>
					[...cell.querySelectorAll("p")].map(text),
				);
				const link = row.querySelector('a[href*="/invoices/download"]');
				return {
					cells: cells.map(visible),
					parts: total,
					href: link ? new URL(link.href, location.href).href : "",
				};
			})
		: [];
	const next = [...document.querySelectorAll("a[href]")].find((anchor) =>
		/next page/i.test(
			anchor.getAttribute("aria-label") || anchor.title || text(anchor),
		),
	);
	const login = Boolean(document.querySelector("input[type=password]"));
	return {
		host: location.host,
		path: location.pathname,
		login,
		headers,
		rows,
		next: next ? new URL(next.href, location.href).href : "",
	};
}

function usDate(value) {
	const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value || "");
	if (!match) return "";
	const [, month, day, year] = match;
	// The account shows US dates (MM/DD/YYYY); anything else is refused, not swapped.
	if (
		Number(month) < 1 ||
		Number(month) > 12 ||
		Number(day) < 1 ||
		Number(day) > 31
	)
		return "";
	return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** Project one page; a table without its named columns or a row without a date, total or link fails. */
export function projectIonos(state) {
	const column = (label) => state.headers.indexOf(label);
	const [date, total, service, number] = [
		"DATE",
		"TOTAL",
		"SERVICE",
		"INVOICE NUMBER",
	].map(column);
	if ([date, total, service, number].some((index) => index < 0)) {
		throw new CommandExecutionError(
			"The IONOS invoice table changed its columns.",
		);
	}
	return state.rows.map((row) => {
		const [amountText = "", type = ""] = row.parts[total] ?? [];
		const money = parseMoney(amountText);
		const iso = usDate(row.cells[date]);
		const href = row.href ? new URL(row.href) : null;
		if (
			!iso ||
			!money ||
			!row.cells[number] ||
			!href ||
			href.host !== IONOS.host ||
			!IONOS.download.test(`${href.pathname}${href.search}`)
		) {
			throw new CommandExecutionError(
				"An IONOS invoice row lacks a date, total, number or download link.",
			);
		}
		return {
			number: row.cells[number].split(" ").pop(),
			date: iso,
			amount: money.amount,
			currency: money.currency,
			status: type,
			service: row.cells[service],
			pdf_url: href.href,
		};
	});
}

async function readState(page) {
	const state = await page.evaluate(readIonosPage);
	if (
		state?.login ||
		IONOS.loginHosts.includes(state?.host) ||
		state?.host !== IONOS.host
	) {
		throw new AuthRequiredError(
			IONOS.host,
			undefined,
			`Please sign in at ${IONOS.start}`,
		);
	}
	return state;
}

/** Every invoice row across all pages of the IONOS invoice list. */
export async function listIonosInvoices(page) {
	await page.goto(IONOS.start);
	let state = await readState(page);
	const rows = [];
	const seen = new Set();
	for (let pageNumber = 0; ; pageNumber += 1) {
		const signature = JSON.stringify(state.rows.map((row) => row.href));
		if (seen.has(signature) || pageNumber >= MAX_PAGES)
			throw new CommandExecutionError("The IONOS paginator repeated a page.");
		seen.add(signature);
		rows.push(...projectIonos(state));
		if (!state.next) break;
		const next = new URL(state.next);
		if (
			next.host !== IONOS.host ||
			next.pathname !== new URL(IONOS.start).pathname
		) {
			throw new CommandExecutionError(
				"The IONOS next-page link left the invoice list.",
			);
		}
		await page.goto(next.href);
		state = await readState(page);
	}
	if (!rows.length) throw new EmptyResultError("vexy-ionos invoices");
	return rows;
}

/** Save one listed invoice PDF, chosen by number or by its listed download URL. */
export async function downloadIonosInvoice(page, args) {
	const { url, number } = invoiceInput(args);
	const invoices = await listIonosInvoices(page);
	const match = invoices.find((invoice) =>
		number ? invoice.number === number : invoice.pdf_url === url,
	);
	if (!match)
		throw new ArgumentError("That invoice is not in the IONOS invoice list.");
	return [await fetchPdfInPage(page, match.pdf_url, args.out)];
}

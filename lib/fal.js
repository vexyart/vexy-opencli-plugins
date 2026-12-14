// this_file: lib/fal.js
import { isAbsolute } from "node:path";
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
	TimeoutError,
} from "@jackwener/opencli/errors";
import { assertHost } from "./guard.js";
import { fetchPdfFromNode } from "./download.js";
import { invoiceInput } from "./invoice-input.js";
import { orbPdfLinks } from "./orb.js";
import { parseMoney } from "./money.js";
import { toIsoDate } from "./dates.js";

export const DOMAIN = "fal.ai";
export const INVOICES = "https://fal.ai/dashboard/usage-billing/invoices";
export const CREDITS = "https://fal.ai/dashboard/usage-billing/credits";
const HOSTED = ["invoices.withorb.com"];
const ASSETS = ["assets.withorb.com"];
export const SITE = "vexy-fal";
const PAGE_TIMEOUT = 10;

function falLogin() {
	return (
		location.origin !== "https://fal.ai" ||
		/\/(?:login|sign-in|signin)(?:\/|$)/i.test(location.pathname) ||
		Boolean(document.querySelector('input[type="password"]'))
	);
}

// This function is serialized into the page. A click is permitted only on the
// nearest unambiguous Next button in an invoice table's pagination controls.
export function readFalTable(advance = false) {
	if (
		location.origin !== "https://fal.ai" ||
		/\/(?:login|sign-in|signin)(?:\/|$)/i.test(location.pathname) ||
		document.querySelector('input[type="password"]')
	)
		return { login: true };
	const clean = (node) => (node?.textContent ?? "").trim();
	for (const table of document.querySelectorAll("table")) {
		const headers = Array.from(table.querySelectorAll("th"), (node) =>
			clean(node).replace(/\s+/g, " ").toLowerCase(),
		);
		const date = headers.indexOf("date");
		const payment = headers.indexOf("payment");
		const amount = headers.indexOf("amount");
		const number = headers.indexOf("invoice number");
		if ([date, payment, amount].includes(-1)) continue;
		const rows = [];
		for (const tr of table.querySelectorAll("tbody tr")) {
			const cells = tr.querySelectorAll("td");
			const invoice = Array.from(tr.querySelectorAll("a[href]")).find(
				(link) => {
					try {
						const url = new URL(link.href);
						// Recent invoices link to the hosted Orb page; older ones link straight to the PDF asset.
						return (
							(url.origin === "https://invoices.withorb.com" &&
								url.pathname === "/view") ||
							(url.origin === "https://assets.withorb.com" &&
								url.pathname.startsWith("/invoice/"))
						);
					} catch {
						return false;
					}
				},
			);
			if (!invoice) continue;
			const paymentText = clean(cells[payment]);
			const status = /^(paid|open|pending|failed|void|refunded)$/i.test(
				paymentText,
			)
				? paymentText
				: undefined;
			rows.push({
				date: clean(cells[date]),
				amount: clean(cells[amount]),
				status,
				number: clean(cells[number]),
				url: invoice.href,
			});
		}
		let next;
		let pageCount;
		for (
			let scope = table.parentElement;
			scope && scope !== document.body;
			scope = scope.parentElement
		) {
			const buttons = Array.from(scope.querySelectorAll("button")).filter(
				(button) =>
					[
						button.getAttribute("aria-label"),
						button.getAttribute("title"),
						clean(button),
					].some((label) => /^next(?: page)?$/i.test(label?.trim() ?? "")),
			);
			const progress = (scope.textContent ?? "").match(
				/\bPage\s+(\d+)\s+of\s+(\d+)\b/i,
			);
			if (progress) pageCount = Number(progress[2]) - Number(progress[1]);
			if (buttons.length === 1) {
				next = buttons[0];
				break;
			}
			if (buttons.length > 1) break;
		}
		const canAdvance = Boolean(
			next && !next.disabled && next.getAttribute("aria-disabled") !== "true",
		);
		if (
			advance &&
			canAdvance &&
			location.pathname === "/dashboard/usage-billing/invoices"
		)
			next.click();
		return {
			rows,
			next: canAdvance,
			missingNext: pageCount > 0 && !canAdvance,
		};
	}
	const empty = /\bno invoices\b/i.test(document.body?.innerText ?? "");
	return { rows: [], missingTable: !empty };
}

function checkFal(snapshot) {
	if (snapshot?.login) throw new AuthRequiredError(DOMAIN);
	if (!Array.isArray(snapshot?.rows) || snapshot.missingTable) {
		throw new CommandExecutionError("Fal invoice table could not be read");
	}
}

function assetUrl(value) {
	const url = assertHost(value, ASSETS);
	if (!url.pathname.startsWith("/invoice/"))
		throw new ArgumentError("Expected an Orb invoice asset URL");
	return url.href;
}

function isAssetUrl(value) {
	try {
		return new URL(value).hostname === ASSETS[0];
	} catch {
		return false;
	}
}

function hostedUrl(value) {
	if (isAssetUrl(value)) return assetUrl(value);
	const url = assertHost(value, HOSTED);
	if (url.pathname !== "/view" || !url.searchParams.get("token")) {
		throw new ArgumentError("Expected an Orb hosted invoice URL");
	}
	return url.href;
}

function invoiceRow(row) {
	const pdf_url = hostedUrl(row.url);
	const date = toIsoDate(row.date);
	const amount = parseMoney(row.amount);
	if (!date || !amount)
		throw new CommandExecutionError(
			"Could not parse a Fal invoice date or amount",
		);
	const { number, status } = row;
	return {
		number,
		...(!number ? { number_missing: true } : {}),
		date,
		...amount,
		...(status ? { status } : {}),
		pdf_url,
	};
}

async function nextFalPage(page, previous) {
	const advanced = await page.evaluate(readFalTable, true);
	checkFal(advanced);
	if (!advanced.next)
		throw new CommandExecutionError("Fal invoice pagination control changed");
	const deadline = Date.now() + PAGE_TIMEOUT * 1000;
	while (Date.now() < deadline) {
		await page.wait({ time: 0.15 });
		const snapshot = await page.evaluate(readFalTable);
		checkFal(snapshot);
		if (snapshot.rows.length && JSON.stringify(snapshot.rows) !== previous)
			return snapshot;
	}
	throw new TimeoutError("Fal invoice pagination", PAGE_TIMEOUT);
}

export async function falInvoices(page) {
	// Loading indicators are not invoice data. Give the dashboard a bounded
	// opportunity to render either its table or the login page.
	try {
		await page.wait({
			selector: 'table, input[type="password"]',
			timeout: PAGE_TIMEOUT,
		});
	} catch {
		// The following read distinguishes login, an empty table and a read error.
	}
	const pages = new Set();
	const invoices = new Map();
	let snapshot = await page.evaluate(readFalTable);
	// The table renders as an empty skeleton first; wait for invoice links to appear.
	const deadline = Date.now() + PAGE_TIMEOUT * 1000;
	let empties = 0;
	while (
		!snapshot.login &&
		!snapshot.rows?.length &&
		Date.now() < deadline &&
		empties < 6
	) {
		empties += 1;
		await page.wait({ time: 0.4 });
		snapshot = await page.evaluate(readFalTable);
	}
	while (true) {
		checkFal(snapshot);
		const signature = JSON.stringify(snapshot.rows);
		if (pages.has(signature))
			throw new CommandExecutionError("Fal invoice pagination repeated a page");
		pages.add(signature);
		for (const row of snapshot.rows) invoices.set(row.url, invoiceRow(row));
		if (snapshot.missingNext)
			throw new CommandExecutionError(
				"Fal invoice list shows more pages but Next is unavailable",
			);
		if (!snapshot.next) break;
		snapshot = await nextFalPage(page, signature);
	}
	if (!invoices.size) throw new EmptyResultError(`${SITE} invoices`);
	return [...invoices.values()];
}

export async function falInvoicePdf(page, args) {
	const { out } = args;
	let { url, number } = invoiceInput(args);
	if (typeof out !== "string" || !isAbsolute(out))
		throw new ArgumentError("Use an absolute --out file path");
	if (!url) {
		const invoices = await falInvoices(page);
		url = invoices.find((row) => row.number === String(number))?.pdf_url;
		if (!url)
			throw new EmptyResultError(
				`${SITE} invoice-pdf`,
				"No invoice has that number",
			);
	}
	// Orb URLs are signed data. Neither navigation nor download errors may echo
	// them, even if an underlying driver includes its URL in the error message.
	const source = hostedUrl(url);
	if (await page.evaluate(falLogin)) throw new AuthRequiredError(DOMAIN);
	if (isAssetUrl(source)) return [await fetchPdfFromNode(source, out, ASSETS)];
	let links;
	try {
		await page.goto(source);
		links = await orbPdfLinks(page);
	} catch (error) {
		if (error instanceof EmptyResultError) throw error;
		if (error instanceof TimeoutError)
			throw new TimeoutError("Opening the Orb invoice", PAGE_TIMEOUT);
		throw new CommandExecutionError(
			"Could not open the Orb invoice or read its download link",
		);
	}
	if (!links?.invoice)
		throw new EmptyResultError(
			`${SITE} invoice-pdf`,
			"No Orb invoice download link found",
		);
	const pdf = assertHost(links.invoice, ASSETS);
	if (!pdf.pathname.startsWith("/invoice/"))
		throw new CommandExecutionError("Orb did not return an invoice asset");
	return [await fetchPdfFromNode(pdf.href, out, ASSETS)];
}

export function readFalBalance() {
	const currency = /[-−]?\s*(?:US\$|\$|USD)\s*[-−]?[\d,.]+|[-−]?[\d,.]+\s+USD/i;
	const lines = (document.body?.innerText ?? "")
		.split(/\n+/)
		.map((line) => line.trim());
	for (const [index, line] of lines.entries()) {
		if (!/^current balance\b/i.test(line)) continue;
		const match = line.match(currency) ?? lines[index + 1]?.match(currency);
		if (match) return match[0].replace(/^US\$/, "$");
	}
	return null;
}

export async function falCredits(page) {
	try {
		await page.wait({ text: "Current balance", timeout: PAGE_TIMEOUT });
	} catch {
		// Check for a login page before attempting to interpret the balance.
	}
	if (await page.evaluate(falLogin)) throw new AuthRequiredError(DOMAIN);
	// The balance appears after the label; keep reading until a parsable amount shows up.
	const deadline = Date.now() + PAGE_TIMEOUT * 1000;
	let match = parseMoney(await page.evaluate(readFalBalance));
	while (!match && Date.now() < deadline) {
		await page.wait({ time: 0.4 });
		match = parseMoney(await page.evaluate(readFalBalance));
	}
	if (!match)
		throw new EmptyResultError(
			`${SITE} credits`,
			"The credits page did not show a current balance",
		);
	return [{ balance: match.amount, currency: match.currency }];
}

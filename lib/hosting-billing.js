// this_file: lib/hosting-billing.js
// hosting.com (formerly A2 Hosting) invoices: the client area's Billing → Invoices table
// (my.hosting.com/billing/invoices: invoice number with the product names under it, issue
// date "17 August 2026 at 10:22", total, amount remaining, status). Read-only; list only.
// A pager on the page is not followed: its presence fails the command rather than truncating.
import {
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { toIsoDate } from "./dates.js";
import { parseMoney } from "./money.js";

export const HOSTING = {
	host: "my.hosting.com",
	start: "https://my.hosting.com/billing/invoices",
};
const POLLS = 20;
const EMPTY_READS = 5;

/** Browser callback: the invoice table rows, a pager marker, or a pending, empty or sign-in marker. */
export function readHostingInvoices() {
	if (
		location.host !== "my.hosting.com" ||
		/\/(login|sign-?in)/i.test(location.pathname)
	)
		return { auth: true };
	if (document.querySelector("input[type=password]")) return { auth: true };
	const table = [...document.querySelectorAll("table")].find(
		(t) =>
			/Invoice #/i.test(t.innerText) && /Amount remaining/i.test(t.innerText),
	);
	if (!table)
		return /no invoices/i.test(document.body.innerText)
			? { empty: true }
			: { pending: true };
	if (!table.querySelector("tbody tr")) return { pending: true };
	// Columns by header text, so a new column cannot shift a value into another field.
	const headers = [...table.querySelectorAll("thead th")].map((th) =>
		th.innerText.trim().toLowerCase(),
	);
	const at = (name) => headers.findIndex((h) => h.startsWith(name));
	const col = {
		number: at("invoice #"),
		issued: at("issued"),
		total: at("total"),
		remaining: at("amount remaining"),
		status: at("status"),
	};
	if (Object.values(col).some((index) => index < 0))
		return { error: "The hosting.com invoice table changed its columns." };
	// Any sign of a second page: next/more controls by text, label or title, arrow glyphs,
	// numbered page buttons, or an "x–y of z" caption larger than the table.
	const label = (e) =>
		`${e.innerText || ""} ${e.getAttribute("aria-label") || ""} ${e.getAttribute("title") || ""}`.trim();
	const controls = [
		...document.querySelectorAll("button,a,[role=button],[aria-label],[title]"),
	];
	const rows = [...table.querySelectorAll("tbody tr")];
	const caption = /(\d+)\s*[-–]\s*(\d+)\s+of\s+(\d+)/i.exec(
		document.body.innerText,
	);
	const pager =
		controls.some((e) =>
			/\b(next|load more|show more|more results)\b|^[›»]$/i.test(label(e)),
		) ||
		controls.some(
			(e) =>
				/^[2-9]$/.test((e.innerText || "").trim()) &&
				e.closest("nav,[class*=paginat],[aria-label*=paginat i]"),
		) ||
		Boolean(caption && Number(caption[3]) > rows.length) ||
		/\bpage\s+\d+\s+of\s+([2-9]|\d{2,})\b/i.test(document.body.innerText);
	return {
		pager,
		rows: rows.map((row) => {
			const cells = [...row.querySelectorAll("td")].map((cell) =>
				cell.innerText.trim(),
			);
			const [number, ...products] = (cells[col.number] || "")
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean);
			return {
				number: number || "",
				products: products.join(" "),
				issued: cells[col.issued] || "",
				total: cells[col.total] || "",
				remaining: cells[col.remaining] || "",
				status: cells[col.status] || "",
			};
		}),
	};
}

/** One table row as an invoice row; missing fields fail loudly. */
export function projectHostingRow(row) {
	const date = toIsoDate(
		String(row.issued).replace(/\s+at\s+\d{1,2}:\d{2}.*$/i, ""),
	);
	const total = parseMoney(row.total);
	const remaining = parseMoney(row.remaining);
	if (
		!/^[A-Z]+-INV-\d+$/i.test(row.number) ||
		!date ||
		!total ||
		!remaining ||
		remaining.currency !== total.currency
	) {
		throw new CommandExecutionError(
			`hosting.com invoice ${row.number || "(no number)"} lacks a number, date or amount.`,
		);
	}
	return {
		number: row.number,
		date,
		amount: total.amount,
		currency: total.currency,
		remaining: remaining.amount,
		status: row.status,
		products: row.products,
	};
}

/** Every invoice in the hosting.com client area. */
export async function listHostingInvoices(page) {
	await page.goto(HOSTING.start);
	let empties = 0;
	for (let attempt = 0; attempt < POLLS; attempt += 1) {
		const state = await page.evaluate(readHostingInvoices);
		if (!state || state.auth)
			throw new AuthRequiredError(
				HOSTING.host,
				undefined,
				`Please sign in at ${HOSTING.start}`,
			);
		if (state.error) throw new CommandExecutionError(state.error);
		// "No invoices" can show for a moment before the data arrives; believe it only when it holds.
		empties = state.empty ? empties + 1 : 0;
		if (empties >= EMPTY_READS)
			throw new EmptyResultError("vexy-a2hosting invoices");
		if (state.empty) {
			await page.wait({ time: 1 });
			continue;
		}
		if (!state.pending) {
			if (state.pager)
				throw new CommandExecutionError(
					"The hosting.com invoice list has more pages, which this reader does not follow.",
				);
			const rows = state.rows.map(projectHostingRow);
			if (new Set(rows.map((row) => row.number)).size !== rows.length)
				throw new CommandExecutionError(
					"Two hosting.com rows share an invoice number.",
				);
			return rows.sort((a, b) => b.date.localeCompare(a.date));
		}
		await page.wait({ time: 1 });
	}
	throw new CommandExecutionError(
		"The hosting.com invoice table did not load.",
	);
}

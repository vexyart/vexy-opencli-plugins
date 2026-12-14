// this_file: lib/joker-billing.js
// Joker.com invoices: Joker bills account top-ups ("credit-increase" orders); domain orders are
// paid from that credit and carry no invoice. The order history's own API
// (/api/v1/user/orders?page=N, newest first) lists the orders; the page's "Download invoice"
// link (/?mode=user&do_next=invoice&id=<order>) serves the PDF, and its Content-Disposition
// file name carries the invoice number. The reader reads only those headers and cancels the
// body. Read-only GETs; list only.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { invoiceWindow } from "./microsoft-billing.js";

export const JOKER = {
	host: "joker.com",
	start: "https://joker.com/user/orders",
};
export const DEFAULT_MONTHS = 24;
const MAX_MONTHS = 120;
const MAX_PAGES = 100;

/** Browser callback: top-up orders dated on or after `start`, with their invoice numbers. */
export async function readJokerTopUps(start, maxPages) {
	if (location.host !== "joker.com") return { auth: true };
	const getJson = async (path) => {
		let response;
		try {
			response = await fetch(path, {
				credentials: "include",
				headers: { accept: "application/json" },
			});
		} catch {
			return { error: "The Joker order API could not be reached." };
		}
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		if (!response.ok)
			return { error: `The Joker order API answered ${response.status}.` };
		try {
			return { body: await response.json() };
		} catch {
			return { error: "The Joker order API changed its shape." };
		}
	};
	const settings = await getJson("/api/v1/config/app-settings");
	if (settings.auth || settings.error) return settings;
	if (settings.body?.result?.authenticated !== true) return { auth: true };
	const orders = [];
	let pages = 1;
	let pastWindow = false;
	for (let page = 1; page <= pages; page += 1) {
		if (page > maxPages)
			return { error: "The Joker order history did not end." };
		const got = await getJson(`/api/v1/user/orders?page=${page}`);
		if (got.auth || got.error) return got;
		const result = got.body?.result;
		if (
			!Array.isArray(result?.items) ||
			!Number.isInteger(result.pages) ||
			result.pages < 1
		)
			return { error: "The Joker order API changed its shape." };
		pages = result.pages;
		if (page < pages && result.items.length !== Number(result.page_size))
			return { error: `The Joker order history page ${page} was short.` };
		orders.push(...result.items);
		// One page past the window edge, in case dates and ids are slightly out of step.
		const oldest = result.items.at(-1)?.date?.date || "";
		if (pastWindow) break;
		if (oldest && oldest.slice(0, 10) < start) pastWindow = true;
	}
	const topUps = orders.filter(
		(order) =>
			order.status === "ok" &&
			(order.date?.date || "").slice(0, 10) >= start &&
			Array.isArray(order.details) &&
			order.details.some((detail) => detail.product === "credit-increase"),
	);
	const items = [];
	for (const order of topUps) {
		const pdf = `https://joker.com/?mode=user&do_next=invoice&id=${encodeURIComponent(order.id)}`;
		let response;
		try {
			response = await fetch(pdf, { credentials: "include" });
		} catch {
			return {
				error: `The Joker invoice of order ${order.id} could not be reached.`,
			};
		}
		const type = response.headers.get("content-type") || "";
		const name = response.headers.get("content-disposition") || "";
		try {
			await response.body?.cancel();
		} catch {
			/* the headers are all we need */
		}
		if (!response.ok || !/application\/pdf/i.test(type))
			return { error: `The Joker invoice of order ${order.id} is not a PDF.` };
		items.push({
			id: order.id,
			date: order.date.date,
			amount: order.amount,
			currency: order.currency,
			invoice:
				/filename="?joker_com_invoice_(\d{6,10})\.pdf"?\s*(?:;|$)/i.exec(
					name,
				)?.[1] || "",
			pdf,
		});
	}
	return { items };
}

/** One top-up as a row; missing fields fail loudly. Top-ups are listed as negative amounts. */
export function projectJoker(item) {
	const date = /^(\d{4}-\d{2}-\d{2})\s/.exec(item.date || "")?.[1];
	const amount = /^-\d+(\.\d+)?$/.test(String(item.amount ?? ""))
		? -Number(item.amount)
		: NaN;
	if (
		item.id === undefined ||
		item.id === null ||
		item.id === "" ||
		!date ||
		!Number.isFinite(amount) ||
		!/^[A-Z]{3}$/.test(item.currency || "")
	) {
		throw new CommandExecutionError(
			`Joker order ${item.id ?? "(no id)"} lacks an id, date, amount or currency.`,
		);
	}
	const row = {
		number: item.invoice || String(item.id),
		date,
		amount,
		currency: item.currency,
		order: String(item.id),
		pdf_url: item.pdf,
	};
	if (!item.invoice) row.number_missing = true;
	return row;
}

/** Every Joker top-up invoice of the last `months` months. */
export async function listJokerInvoices(page, args = {}) {
	const count = Number(args.months ?? DEFAULT_MONTHS);
	if (!Number.isInteger(count) || count < 1 || count > MAX_MONTHS) {
		throw new ArgumentError(
			`--months must be a whole number from 1 to ${MAX_MONTHS}.`,
		);
	}
	await page.goto(JOKER.start);
	await page.wait({ time: 3 });
	const { start } = invoiceWindow(new Date().toISOString().slice(0, 10), count);
	const result = await page.evaluate(readJokerTopUps, start, MAX_PAGES);
	if (!result || result.auth)
		throw new AuthRequiredError(
			JOKER.host,
			undefined,
			`Please sign in at ${JOKER.start}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	if (!Array.isArray(result.items))
		throw new CommandExecutionError("The Joker reader returned no list.");
	const rows = result.items.map(projectJoker);
	if (new Set(rows.map((row) => row.order)).size !== rows.length)
		throw new CommandExecutionError("Two Joker orders share an id.");
	if (new Set(rows.map((row) => row.number)).size !== rows.length)
		throw new CommandExecutionError("Two Joker invoices share a number.");
	if (!rows.length) throw new EmptyResultError("vexy-joker invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

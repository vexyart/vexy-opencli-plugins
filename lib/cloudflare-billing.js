// this_file: lib/cloudflare-billing.js
// Cloudflare billing history: the dashboard's own API (/api/v4/accounts and
// /api/v4/accounts/<id>/billing/history, paged by result_info.next_page) lists every
// invoice with its IN- number, time, amount and currency. Read-only GETs from inside
// the signed-in dashboard; list only. Dates are the UTC day of `occurred_at`.
import {
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";

export const CLOUDFLARE = {
	host: "dash.cloudflare.com",
	start: "https://dash.cloudflare.com/",
};
const PAGE_SIZE = 50;
const MAX_PAGES = 40;

/** Browser callback: every account's billing history through the dashboard API. */
export async function readCloudflareHistory(pageSize, maxPages) {
	if (
		location.host !== "dash.cloudflare.com" ||
		/\/login(?:\/|$)/.test(location.pathname)
	)
		return { auth: true };
	const get = async (path) => {
		const response = await fetch(path, {
			credentials: "include",
			headers: { accept: "application/json" },
		});
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		if (!response.ok)
			return { error: `The Cloudflare API answered ${response.status}.` };
		const body = await response.json();
		if (!body?.success || !Array.isArray(body.result))
			return { error: "The Cloudflare API changed its shape." };
		return { body };
	};
	const accounts = await get("/api/v4/accounts?per_page=50");
	if (accounts.auth || accounts.error) return accounts;
	if (Number(accounts.body.result_info?.total_pages) > 1)
		return { error: "More Cloudflare accounts than one page; not read." };
	const out = [];
	for (const account of accounts.body.result) {
		for (let page = 1; ; page += 1) {
			if (page > maxPages)
				return { error: "The Cloudflare billing history did not end." };
			const history = await get(
				`/api/v4/accounts/${encodeURIComponent(account.id)}/billing/history?per_page=${pageSize}&page=${page}`,
			);
			if (history.auth || history.error) return history;
			for (const item of history.body.result) {
				out.push({
					id: item.id,
					type: item.type,
					occurred: item.occurred_at,
					amount: item.amount,
					currency: item.currency,
					number: item.receipt_id,
					status: item.status,
				});
			}
			const next = history.body.result_info?.next_page;
			if (typeof next !== "boolean")
				return { error: "The Cloudflare API changed its shape." };
			if (!next) break;
		}
	}
	return { items: out };
}

/** One history item as a row; missing fields fail loudly. */
export function projectCloudflare(item) {
	const date = /^(\d{4}-\d{2}-\d{2})T/.exec(item.occurred || "")?.[1];
	const currency = String(item.currency || "").toUpperCase();
	if (
		!item.number ||
		!date ||
		!Number.isFinite(item.amount) ||
		!/^[A-Z]{3}$/.test(currency)
	) {
		throw new CommandExecutionError(
			`Cloudflare billing item ${item.number || "(no number)"} lacks a number, date, amount or currency.`,
		);
	}
	return {
		number: item.number,
		date,
		amount: item.amount,
		currency,
		type: item.type || "",
		status: item.status || "",
	};
}

/** Every billing-history item of every account the signed-in user can see. */
export async function listCloudflareInvoices(page) {
	await page.goto(CLOUDFLARE.start);
	const result = await page.evaluate(
		readCloudflareHistory,
		PAGE_SIZE,
		MAX_PAGES,
	);
	if (!result || result.auth)
		throw new AuthRequiredError(
			CLOUDFLARE.host,
			undefined,
			`Please sign in at ${CLOUDFLARE.start}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	const seen = new Set();
	if (result.items.some((item) => !item.id))
		throw new CommandExecutionError("A Cloudflare billing item has no id.");
	const rows = result.items
		.filter((item) => !seen.has(item.id) && seen.add(item.id))
		.map(projectCloudflare);
	if (!rows.length) throw new EmptyResultError("vexy-cloudflare invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

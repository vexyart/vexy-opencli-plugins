// this_file: lib/webshare-billing.js
// Webshare payments: the dashboard's own API (proxy.webshare.io/api/v2/payment/transaction/,
// paged by `next`), called from inside the signed-in dashboard with the session token the
// dashboard keeps in its `newDesignLoginToken` cookie. The token never leaves the page.
// The API has no invoice number (Webshare mails the numbered invoices), so each row carries
// the transaction id as `number` with `number_missing`; amounts are US dollars, the only
// currency Webshare bills in. Read-only GETs; list only.
import {
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";

export const WEBSHARE = {
	host: "dashboard.webshare.io",
	start: "https://dashboard.webshare.io/subscription/billing",
};
const MAX_PAGES = 40;

/** Browser callback: every payment transaction, following `next` on the API host only. */
export async function readWebshareTransactions(maxPages) {
	if (
		location.host !== "dashboard.webshare.io" ||
		/\/(login|register)/.test(location.pathname)
	)
		return { auth: true };
	const cookie = document.cookie
		.split(";")
		.map((part) => part.trim())
		.find((part) => part.startsWith("newDesignLoginToken="));
	const token = cookie
		? decodeURIComponent(cookie.slice("newDesignLoginToken=".length))
		: "";
	if (!token) return { auth: true };
	const out = [];
	let total = NaN;
	let url =
		"https://proxy.webshare.io/api/v2/payment/transaction/?page_size=100";
	for (let page = 1; url; page += 1) {
		if (page > maxPages)
			return { error: "The Webshare transaction list did not end." };
		let response;
		try {
			response = await fetch(url, {
				headers: {
					authorization: `Token ${token}`,
					accept: "application/json",
				},
			});
		} catch {
			return { error: "The Webshare API could not be reached." };
		}
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		if (!response.ok)
			return { error: `The Webshare API answered ${response.status}.` };
		let body;
		try {
			body = await response.json();
		} catch {
			return { error: "The Webshare API changed its shape." };
		}
		if (!Array.isArray(body?.results))
			return { error: "The Webshare API changed its shape." };
		if (page === 1) total = Number(body.count);
		for (const t of body.results)
			out.push({
				id: t.id,
				date: t.created_at,
				amount: t.amount,
				status: t.status,
				reason: t.reason,
			});
		let next = null;
		if (body.next) {
			try {
				next = new URL(body.next);
			} catch {
				return {
					error: "The Webshare transaction list pointed outside its API.",
				};
			}
			if (next.protocol !== "https:" || next.host !== "proxy.webshare.io")
				return {
					error: "The Webshare transaction list pointed outside its API.",
				};
		}
		url = next ? next.href : null;
	}
	if (Number.isFinite(total) && total !== out.length)
		return {
			error: `The Webshare API reported ${total} transactions but listed ${out.length}.`,
		};
	return { items: out };
}

/** One transaction as a row; missing fields fail loudly. */
export function projectWebshare(item) {
	const date = /^(\d{4}-\d{2}-\d{2})T/.exec(item.date || "")?.[1];
	if (
		item.id === undefined ||
		item.id === null ||
		item.id === "" ||
		!date ||
		!Number.isFinite(item.amount)
	) {
		throw new CommandExecutionError(
			`Webshare transaction ${item.id ?? "(no id)"} lacks an id, date or amount.`,
		);
	}
	return {
		number: String(item.id),
		date,
		amount: item.amount,
		currency: "USD",
		status: item.status || "",
		reason: item.reason || "",
		number_missing: true,
	};
}

/** Every payment transaction of the signed-in Webshare account. */
export async function listWebshareInvoices(page) {
	await page.goto(WEBSHARE.start);
	await page.wait({ time: 3 });
	const result = await page.evaluate(readWebshareTransactions, MAX_PAGES);
	if (!result || result.auth)
		throw new AuthRequiredError(
			WEBSHARE.host,
			undefined,
			`Please sign in at ${WEBSHARE.start}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	if (!Array.isArray(result.items))
		throw new CommandExecutionError("The Webshare reader returned no list.");
	const rows = result.items.map(projectWebshare);
	if (new Set(rows.map((row) => row.number)).size !== rows.length)
		throw new CommandExecutionError("Two Webshare transactions share an id.");
	if (!rows.length) throw new EmptyResultError("vexy-webshare invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

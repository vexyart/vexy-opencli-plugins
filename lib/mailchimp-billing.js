// this_file: lib/mailchimp-billing.js
// Mailchimp billing history: the account's own JSON list behind the Billing History table
// (/account/billing/history/lazy, paged), on the account's data-centre host
// (usNN.admin.mailchimp.com, reached by redirect from admin.mailchimp.com). Read-only GETs;
// list only. Dates are the calendar day Mailchimp prints for the order.
import {
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { parseMoney } from "./money.js";

export const MAILCHIMP = {
	host: "admin.mailchimp.com",
	start: "https://admin.mailchimp.com/account/billing-history/",
};
const PAGE_SIZE = 25;
const MAX_PAGES = 80;
const MONTHS = {
	jan: 1,
	feb: 2,
	mar: 3,
	apr: 4,
	may: 5,
	jun: 6,
	jul: 7,
	aug: 8,
	sep: 9,
	oct: 10,
	nov: 11,
	dec: 12,
};

/** Browser callback: every receipt through the paged JSON list. */
export async function readMailchimpHistory(pageSize, maxPages) {
	if (!/^us\d+\.admin\.mailchimp\.com$/.test(location.host))
		return { auth: true };
	const out = [];
	for (let page = 1; ; page += 1) {
		if (page > maxPages)
			return { error: "The Mailchimp billing history did not end." };
		const response = await fetch(
			`/account/billing/history/lazy?page=${page}&per_page=${pageSize}&sort_by=date&sort_order=desc`,
			{ credentials: "include", headers: { accept: "application/json" } },
		);
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		if (!response.ok)
			return {
				error: `The Mailchimp billing list answered ${response.status}.`,
			};
		let body;
		try {
			body = await response.json();
		} catch {
			return { auth: true };
		}
		if (!Array.isArray(body?.receipts))
			return { error: "The Mailchimp billing list changed its shape." };
		for (const receipt of body.receipts) {
			out.push({
				id: receipt.orderId,
				number: receipt.userOrderId,
				date: receipt.orderDate,
				price: receipt.orderPrice,
				type: receipt.documentType,
				description: receipt.orderDescription,
			});
		}
		const total = Number(body.pagination?.total);
		if (
			body.pagination?.total === undefined ||
			body.pagination?.total === null ||
			!Number.isFinite(total)
		) {
			return { error: "The Mailchimp billing list changed its shape." };
		}
		if (!body.receipts.length || page * pageSize >= total) break;
	}
	return { items: out };
}

/** "Mon, Jan 01, 2024 09:12 AM" → "2024-01-01"; anything else → "". */
export function mailchimpDate(value) {
	const match =
		/^(?:[A-Za-z]{3},\s*)?([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{4})\b/.exec(
			String(value || "").trim(),
		);
	const month = match && MONTHS[match[1].toLowerCase()];
	if (!month) return "";
	const date = new Date(
		Date.UTC(Number(match[3]), month - 1, Number(match[2])),
	);
	// Round-trip: an impossible day such as Feb 30 rolls into the next month and is refused.
	if (
		date.getUTCMonth() !== month - 1 ||
		date.getUTCDate() !== Number(match[2])
	)
		return "";
	return date.toISOString().slice(0, 10);
}

/** One receipt as a row; missing fields fail loudly. */
export function projectMailchimp(item) {
	const date = mailchimpDate(item.date);
	const money = parseMoney(item.price);
	if (!item.number || !date || !money) {
		throw new CommandExecutionError(
			`Mailchimp receipt ${item.number || "(no number)"} lacks a number, date or amount.`,
		);
	}
	return {
		number: item.number,
		date,
		amount: money.amount,
		currency: money.currency,
		type: item.type || "",
		description: item.description || "",
	};
}

/** Every receipt of the signed-in Mailchimp account. */
export async function listMailchimpInvoices(page) {
	await page.goto(MAILCHIMP.start);
	const result = await page.evaluate(
		readMailchimpHistory,
		PAGE_SIZE,
		MAX_PAGES,
	);
	if (!result || result.auth)
		throw new AuthRequiredError(
			MAILCHIMP.host,
			undefined,
			`Please sign in at ${MAILCHIMP.start}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	const seen = new Set();
	if (
		result.items.some(
			(item) => item.id === undefined || item.id === null || item.id === "",
		)
	) {
		throw new CommandExecutionError("A Mailchimp receipt has no order id.");
	}
	const rows = result.items
		.filter((item) => !seen.has(item.id) && seen.add(item.id))
		.map(projectMailchimp);
	if (!rows.length) throw new EmptyResultError("vexy-mailchimp invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

// this_file: lib/microsoft-billing.js
// Microsoft 365 invoices: the admin center's same-origin proxy of the Azure billing API
// (admin.cloud.microsoft/fd/arm/providers/Microsoft.Billing/...), as its Bills and payments
// page uses it. Lists every billing account, then its invoices for a date window. Read-only
// GETs; list only. Dates are the UTC day of `invoiceDate`.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";

export const MICROSOFT = {
	host: "admin.cloud.microsoft",
	start: "https://admin.cloud.microsoft/#/billoverview/invoice-list",
};
export const DEFAULT_MONTHS = 24;
const MAX_MONTHS = 120;
const MAX_PAGES = 40;
const API = "api-version=2020-05-01";

/** First day of the month `count - 1` months before `today`, and the day after `today` (YYYY-MM-DD). */
export function invoiceWindow(today, count) {
	const [year, month, day] = today.split("-").map(Number);
	const start = new Date(Date.UTC(year, month - count, 1))
		.toISOString()
		.slice(0, 10);
	const end = new Date(Date.UTC(year, month - 1, day + 1))
		.toISOString()
		.slice(0, 10);
	return { start, end };
}

/** Browser callback: invoices of every billing account through the /fd/arm proxy. */
export async function readMicrosoftInvoices(window, maxPages, api) {
	if (location.host !== "admin.cloud.microsoft") return { auth: true };
	const get = async (path) => {
		const response = await fetch(path, {
			credentials: "include",
			headers: { accept: "application/json" },
		});
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		if (!response.ok)
			return {
				error: `The Microsoft billing API answered ${response.status}.`,
			};
		let body;
		try {
			body = await response.json();
		} catch {
			return { auth: true };
		}
		if (!Array.isArray(body?.value))
			return { error: "The Microsoft billing API changed its shape." };
		return { body };
	};
	// nextLink points at management.azure.com; only that host is followed, through the proxy.
	const proxied = (link) => {
		let url;
		try {
			url = new URL(link);
		} catch {
			return null;
		}
		return url.protocol === "https:" && url.host === "management.azure.com"
			? `/fd/arm${url.pathname}${url.search}`
			: null;
	};
	const accounts = await get(
		`/fd/arm/providers/Microsoft.Billing/billingAccounts/?${api}`,
	);
	if (accounts.auth || accounts.error) return accounts;
	if (accounts.body.nextLink)
		return {
			error: "More Microsoft billing accounts than one page; not read.",
		};
	const out = [];
	for (const account of accounts.body.value) {
		let path =
			`/fd/arm/providers/Microsoft.Billing/billingAccounts/${encodeURIComponent(account.name)}/invoices?${api}` +
			`&periodStartDate=${window.start}&periodEndDate=${window.end}`;
		for (let page = 1; path; page += 1) {
			if (page > maxPages)
				return { error: "The Microsoft invoice list did not end." };
			const invoices = await get(path);
			if (invoices.auth || invoices.error) return invoices;
			for (const invoice of invoices.body.value) {
				const p = invoice.properties || {};
				out.push({
					number: invoice.name,
					date: p.invoiceDate,
					amount: p.totalAmount?.value,
					currency: p.totalAmount?.currency,
					status: p.status,
					type: p.documentType,
				});
			}
			path = invoices.body.nextLink ? proxied(invoices.body.nextLink) : null;
			if (invoices.body.nextLink && !path)
				return {
					error: "The Microsoft invoice list pointed outside the billing API.",
				};
		}
	}
	return { items: out };
}

/** One invoice as a row; missing fields fail loudly. */
export function projectMicrosoft(item) {
	const date = /^(\d{4}-\d{2}-\d{2})T/.exec(item.date || "")?.[1];
	const currency = String(item.currency || "").toUpperCase();
	if (
		!item.number ||
		!date ||
		!Number.isFinite(item.amount) ||
		!/^[A-Z]{3}$/.test(currency)
	) {
		throw new CommandExecutionError(
			`Microsoft invoice ${item.number || "(no number)"} lacks a number, date, amount or currency.`,
		);
	}
	return {
		number: item.number,
		date,
		amount: item.amount,
		currency,
		status: item.status || "",
		type: item.type || "",
	};
}

/** Every Microsoft 365 invoice of the last `months` months, across billing accounts. */
export async function listMicrosoftInvoices(page, args = {}) {
	const count = Number(args.months ?? DEFAULT_MONTHS);
	if (!Number.isInteger(count) || count < 1 || count > MAX_MONTHS) {
		throw new ArgumentError(
			`--months must be a whole number from 1 to ${MAX_MONTHS}.`,
		);
	}
	await page.goto(MICROSOFT.start);
	await page.wait({ time: 3 });
	const result = await page.evaluate(
		readMicrosoftInvoices,
		invoiceWindow(new Date().toISOString().slice(0, 10), count),
		MAX_PAGES,
		API,
	);
	if (!result || result.auth)
		throw new AuthRequiredError(
			MICROSOFT.host,
			undefined,
			`Please sign in at ${MICROSOFT.start}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	const seen = new Set();
	const rows = result.items
		.filter((item) => !seen.has(item.number) && seen.add(item.number))
		.map(projectMicrosoft);
	if (!rows.length) throw new EmptyResultError("vexy-microsoft invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

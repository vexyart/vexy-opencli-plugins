// this_file: lib/aws-billing.js
// AWS invoices: the Billing console lists each month's invoices through its own
// same-origin route /billing/rest/v1.0/bill/invoice/list?year=&month= (grouped by
// issuing entity). Read-only GETs from inside the console; list only, since the
// PDF is generated on demand by the console's Invoice ID control. Dates are the
// UTC day of the invoice's creation time.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";

export const AWS = {
	start: "https://console.aws.amazon.com/billing/home#/bills",
	domain: "console.aws.amazon.com",
	consoleHost: /^(?:[a-z0-9-]+\.)?console\.aws\.amazon\.com$/,
	signIn: /(?:^|\.)signin\.aws\.amazon\.com$/,
};
export const DEFAULT_MONTHS = 36;
const MAX_MONTHS = 120;

/** The `count` calendar months ending with the month of `today` (ISO date), newest first. */
export function monthsBack(today, count) {
	const [year, month] = today.split("-").map(Number);
	return Array.from({ length: count }, (_, back) => {
		const index = year * 12 + (month - 1) - back;
		return { year: Math.floor(index / 12), month: (index % 12) + 1 };
	});
}

/** Browser callback: each month's invoice list through the console route. */
export async function readAwsInvoices(months) {
	if (/signin\.aws\.amazon\.com$/.test(location.host)) return { auth: true };
	const out = [];
	for (const { year, month } of months) {
		const response = await fetch(
			`/billing/rest/v1.0/bill/invoice/list?year=${year}&month=${month}`,
			{
				credentials: "include",
				headers: { accept: "application/json" },
			},
		);
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		if (!response.ok)
			return {
				host: location.host,
				error: `The AWS invoice list for ${year}-${month} answered ${response.status}.`,
			};
		const body = await response.json();
		if (!Array.isArray(body?.invoicesByEntityList))
			return {
				host: location.host,
				error: "The AWS invoice list changed its shape.",
			};
		for (const entity of body.invoicesByEntityList) {
			for (const invoice of entity.invoicesList ?? []) {
				out.push({
					id: invoice.id,
					type: invoice.type,
					status: invoice.status,
					created: invoice.creationDate,
					amount: invoice.amount?.currencyPaymentAmount?.amount,
					currency: invoice.amount?.currencyPaymentAmount?.currencyCode,
					marketplace: Boolean(entity.isAWSMarketplace),
				});
			}
		}
	}
	return { host: location.host, invoices: out };
}

/** One invoice from the console route as a row; missing fields fail loudly. */
export function projectAws(invoice) {
	// creationDate is in milliseconds; a pre-2000 date means the unit changed.
	if (
		!invoice.id ||
		!Number.isFinite(invoice.created) ||
		invoice.created < Date.UTC(2000, 0, 1) ||
		!Number.isFinite(invoice.amount) ||
		!/^[A-Z]{3}$/.test(invoice.currency || "")
	) {
		throw new CommandExecutionError(
			"An AWS invoice lacks an id, date, amount or currency.",
		);
	}
	return {
		number: invoice.id,
		date: new Date(invoice.created).toISOString().slice(0, 10),
		amount: invoice.amount,
		currency: invoice.currency,
		status: invoice.status || "",
		type: invoice.type || "",
		marketplace: invoice.marketplace,
	};
}

/** Every AWS invoice of the last `months` billing months. */
export async function listAwsInvoices(page, args = {}) {
	const count = Number(args.months ?? DEFAULT_MONTHS);
	if (!Number.isInteger(count) || count < 1 || count > MAX_MONTHS) {
		throw new ArgumentError(
			`--months must be a whole number from 1 to ${MAX_MONTHS}.`,
		);
	}
	await page.goto(AWS.start);
	const result = await page.evaluate(
		readAwsInvoices,
		monthsBack(new Date().toISOString().slice(0, 10), count),
	);
	if (!result || result.auth)
		throw new AuthRequiredError(
			AWS.domain,
			undefined,
			`Please sign in at ${AWS.start}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	if (!AWS.consoleHost.test(result.host || ""))
		throw new AuthRequiredError(
			AWS.domain,
			undefined,
			`Please sign in at ${AWS.start}`,
		);
	const seen = new Set();
	const rows = result.invoices
		.filter((invoice) => !seen.has(invoice.id) && seen.add(invoice.id))
		.map(projectAws);
	if (!rows.length) throw new EmptyResultError("vexy-aws invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

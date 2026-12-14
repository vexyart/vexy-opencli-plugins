// this_file: lib/replicate-billing.js
// Replicate billing: the account page's own API (replicate.com/api/organizations/<org>/...), called
// from the signed-in billing page with its cookies. The organisation is the one the billing page
// shows (Replicate's account switcher); its slug is read from the page, never configured here.
// Invoices are monthly usage statements with no invoice number and no PDF (the page offers JSON
// only), so `number` is the invoice id with `number_missing` and `url` is the invoice page.
// Amounts are decimal strings, taken as US dollars. Read-only GETs; list only.
import {
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";

export const REPLICATE = {
	host: "replicate.com",
	start: "https://replicate.com/account/billing",
};

/** Browser callback: the billing organisation's invoices and balances, or { auth } / { error }. */
export async function readReplicateBilling() {
	if (
		location.host !== "replicate.com" ||
		!location.pathname.startsWith("/account/billing")
	)
		return { auth: true };
	const orgs = new Set();
	for (const anchor of document.querySelectorAll('a[href*="/orgs/"]')) {
		let target;
		try {
			target = new URL(anchor.getAttribute("href"), location.href);
		} catch {
			continue;
		}
		const slug = /^\/orgs\/([A-Za-z0-9_-]+)\//.exec(target.pathname)?.[1];
		if (target.host === "replicate.com" && slug) orgs.add(slug);
	}
	if (!orgs.size) return { org: false };
	if (orgs.size > 1)
		return {
			error: "The Replicate billing page links to more than one organisation.",
		};
	const [org] = orgs;
	const get = async (path) => {
		let response;
		try {
			response = await fetch(
				`/api/organizations/${encodeURIComponent(org)}${path}`,
				{ credentials: "include", headers: { accept: "application/json" } },
			);
		} catch {
			return { error: "The Replicate API could not be reached." };
		}
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		if (!response.ok)
			return { error: `The Replicate API answered ${response.status}.` };
		try {
			return { body: await response.json() };
		} catch {
			return { error: "The Replicate API changed its shape." };
		}
	};
	const invoices = await get("/invoices");
	if (!invoices.body) return invoices;
	if (
		!Array.isArray(invoices.body.invoices) ||
		typeof invoices.body.invoice_urls !== "object" ||
		!invoices.body.invoice_urls
	)
		return { error: "The Replicate API changed its shape." };
	// The list is unpaged today: a paging key would mean rows beyond this answer.
	if (
		["next", "previous", "has_more", "cursor", "page", "count"].some(
			(key) => key in invoices.body,
		)
	)
		return {
			error:
				"The Replicate invoice list is now paged; the reader needs updating.",
		};
	const credit = await get("/unused-credit");
	if (!credit.body) return credit;
	const balance = await get("/current-invoice-balance");
	if (!balance.body) return balance;
	const items = invoices.body.invoices.map((invoice) => ({
		id: invoice.id,
		start: invoice.started_on,
		end: invoice.ended_before ?? null,
		status: invoice.status,
		type: invoice.type,
		total: invoice.total_cost,
		url: invoices.body.invoice_urls[invoice.id] ?? null,
	}));
	return {
		items,
		credit: credit.body.unused_credit,
		outstanding: balance.body.outstanding_balance,
	};
}

const amount = (value, label) => {
	if (typeof value !== "string" || !/^-?\d+(\.\d+)?$/.test(value))
		throw new CommandExecutionError(`The Replicate ${label} is not an amount.`);
	return Number(value);
};

/** One invoice as a row; missing fields or a link off replicate.com fail loudly. */
export function projectReplicate(item) {
	const date = /^\d{4}-\d{2}-\d{2}$/.test(item.start ?? "") ? item.start : null;
	let url = null;
	try {
		url = new URL(item.url);
	} catch {
		/* checked below */
	}
	if (!item.id || !date || !item.status)
		throw new CommandExecutionError(
			`Replicate invoice ${item.id ?? "(no id)"} lacks an id, start date or status.`,
		);
	if (
		!url ||
		url.protocol !== "https:" ||
		url.host !== "replicate.com" ||
		!url.pathname.endsWith(`/invoices/${item.id}`)
	) {
		throw new CommandExecutionError(
			`Replicate invoice ${item.id} links outside its invoice pages.`,
		);
	}
	return {
		number: String(item.id),
		date,
		period_end: item.end ?? "",
		amount: amount(item.total, `invoice ${item.id} total`),
		currency: "USD",
		status: item.status.toLowerCase(),
		type: item.type ?? "",
		url: url.href,
		number_missing: true,
	};
}

async function readBilling(page) {
	await page.goto(REPLICATE.start);
	await page.wait({ time: 3 });
	const result = await page.evaluate(readReplicateBilling);
	if (!result || result.auth)
		throw new AuthRequiredError(
			REPLICATE.host,
			undefined,
			`Please sign in at ${REPLICATE.start}`,
		);
	if (result.org === false)
		throw new CommandExecutionError(
			`The Replicate billing page shows no organisation; switch it to the paying organisation at ${REPLICATE.start}?action=switch-account.`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	if (!Array.isArray(result.items))
		throw new CommandExecutionError("The Replicate reader returned no list.");
	return result;
}

/** Every usage invoice of the organisation the billing page shows, newest first. */
export async function listReplicateInvoices(page) {
	const rows = (await readBilling(page)).items.map(projectReplicate);
	if (new Set(rows.map((row) => row.number)).size !== rows.length)
		throw new CommandExecutionError("Two Replicate invoices share an id.");
	if (!rows.length) throw new EmptyResultError("vexy-replicate invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

/** Unused prepaid credit and the balance of the open invoice. */
export async function readReplicateCredits(page) {
	const result = await readBilling(page);
	return [
		{
			unused_credit: amount(result.credit, "unused credit"),
			outstanding_balance: amount(result.outstanding, "outstanding balance"),
			currency: "USD",
		},
	];
}

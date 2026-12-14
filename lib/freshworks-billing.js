// this_file: lib/freshworks-billing.js
// Freshworks invoices: the organisation admin's own billing API on the customer's
// organisation host (<org>.freshworks.com, passed as --host from the installation registry; the
// name is never stored here). GET /api/v2/ubx/organisations/-/subscriptions lists the
// subscriptions; POST /api/v2/ubx/invoices/list?page=N&size=25 (zero-based pages, body
// {subscription_ids}) lists each one's invoices. Every response carries a fresh x-xsrf-token header,
// which the next request must send; the token stays in the page. The POST only lists. Read-only.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";

const SUFFIX = ".freshworks.com";
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PAGE_SIZE = 25;
const MAX_PAGES = 40;

/** The organisation host, lower-cased; throws unless it is one name under freshworks.com. */
export function freshworksHost(value) {
	const host = String(value ?? "")
		.trim()
		.toLowerCase();
	if (!host.endsWith(SUFFIX) || !LABEL.test(host.slice(0, -SUFFIX.length))) {
		throw new ArgumentError(
			`--host must be one name under ${SUFFIX.slice(1)} (the organisation admin host).`,
		);
	}
	return host;
}

/** Browser callback: every invoice of every subscription of the organisation, or { auth } / { error }. */
export async function readFreshworksInvoices(host, pageSize, maxPages) {
	if (location.host !== host || /\/(login|signin)/i.test(location.pathname))
		return { auth: true };
	let token = null;
	const call = async (url, init = {}) => {
		let response;
		try {
			response = await fetch(url, {
				...init,
				credentials: "include",
				headers: {
					accept: "application/json",
					...(init.body ? { "content-type": "application/json" } : {}),
					...(token ? { "x-xsrf-token": token } : {}),
				},
			});
		} catch {
			return { error: "The Freshworks API could not be reached." };
		}
		const sent = Boolean(token);
		token = response.headers.get("x-xsrf-token") || token;
		if (response.status === 401) return { auth: true };
		// A refused request that carried a token means the token handling broke, not the sign-in.
		if (response.status === 403)
			return sent
				? { error: "The Freshworks API refused the request token." }
				: { auth: true };
		if (!response.ok)
			return { error: `The Freshworks API answered ${response.status}.` };
		try {
			return { body: await response.json() };
		} catch {
			return { error: "The Freshworks API changed its shape." };
		}
	};
	const subscriptions = await call("/api/v2/ubx/organisations/-/subscriptions");
	if (!subscriptions.body) return subscriptions;
	if (!Array.isArray(subscriptions.body.list))
		return { error: "The Freshworks API changed its shape." };
	const ids = subscriptions.body.list.map((entry) => entry?.subscription?.id);
	if (ids.some((id) => id === undefined || id === null || id === ""))
		return { error: "A Freshworks subscription has no id." };
	const items = [];
	for (const id of ids) {
		let total = null;
		let read = 0;
		for (let page = 0; ; page += 1) {
			if (page >= maxPages)
				return { error: "The Freshworks invoice list did not end." };
			const answer = await call(
				`/api/v2/ubx/invoices/list?page=${page}&size=${pageSize}`,
				{
					method: "POST",
					body: JSON.stringify({ subscription_ids: [String(id)] }),
				},
			);
			if (!answer.body) return answer;
			const body = answer.body;
			if (
				!Array.isArray(body.content) ||
				typeof body.last !== "boolean" ||
				!Number.isInteger(body.total_elements) ||
				body.number !== page
			) {
				return { error: "The Freshworks invoice list changed its shape." };
			}
			if (total === null) total = body.total_elements;
			for (const invoice of body.content) {
				items.push({
					id: invoice.invoice_id,
					issued: invoice.invoice_doc_date,
					due: invoice.invoice_due_date,
					status: invoice.invoice_status,
					total: invoice.total_in_cents,
					owed: invoice.amount_due_in_cents,
					currency: invoice.currency_code,
					deleted: Boolean(invoice.is_deleted),
					voided: Boolean(invoice.voided_at),
				});
			}
			read += body.content.length;
			if (body.last) break;
			if (!body.content.length)
				return {
					error:
						"The Freshworks invoice list returned an empty page before its end.",
				};
		}
		if (read !== total)
			return {
				error: `Freshworks reported ${total} invoices for a subscription but listed ${read}.`,
			};
	}
	return { items, subscriptions: ids.length };
}

const isoDate = (value) =>
	/^(\d{4}-\d{2}-\d{2})T/.exec(value ?? "")?.[1] ?? null;

/** One invoice as a row; amounts are cents; missing fields fail loudly. */
export function projectFreshworks(item) {
	const date = isoDate(item.issued);
	if (
		!/^[A-Z]{2}\d+$/.test(item.id ?? "") ||
		!date ||
		!Number.isInteger(item.total) ||
		!/^[A-Z]{3}$/.test(item.currency ?? "")
	) {
		throw new CommandExecutionError(
			`Freshworks invoice ${item.id ?? "(no id)"} lacks a number, date, amount or currency.`,
		);
	}
	if (
		item.owed !== undefined &&
		item.owed !== null &&
		!Number.isInteger(item.owed)
	) {
		throw new CommandExecutionError(
			`Freshworks invoice ${item.id} has an unreadable amount due.`,
		);
	}
	return {
		number: item.id,
		date,
		due_date: isoDate(item.due) ?? "",
		amount: item.total / 100,
		amount_due: Number.isInteger(item.owed) ? item.owed / 100 : 0,
		currency: item.currency,
		status: item.voided
			? "voided"
			: item.deleted
				? "deleted"
				: String(item.status ?? "").toLowerCase(),
	};
}

/** Every invoice of the Freshworks organisation at `host`, newest first. */
export async function listFreshworksInvoices(page, hostArg) {
	const host = freshworksHost(hostArg);
	await page.goto(`https://${host}/subscriptions`);
	await page.wait({ time: 3 });
	const result = await page.evaluate(
		readFreshworksInvoices,
		host,
		PAGE_SIZE,
		MAX_PAGES,
	);
	if (!result || result.auth)
		throw new AuthRequiredError(
			host,
			undefined,
			`Please sign in at https://${host}/`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	if (!Array.isArray(result.items))
		throw new CommandExecutionError("The Freshworks reader returned no list.");
	const rows = result.items.map(projectFreshworks);
	if (new Set(rows.map((row) => row.number)).size !== rows.length)
		throw new CommandExecutionError("Two Freshworks invoices share a number.");
	if (!rows.length) throw new EmptyResultError("vexy-freshworks invoices");
	return rows.sort(
		(a, b) => b.date.localeCompare(a.date) || b.number.localeCompare(a.number),
	);
}

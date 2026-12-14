// this_file: lib/webflow-billing.js
// Webflow invoices: every workspace the signed-in user belongs to has a billing
// target whose Stripe customer the dashboard lists through its own same-origin
// JSON routes (/api/workspaces, /api/billing/<target>, /api/stripe/customers/<id>/
// invoices, paged with starting_after). Read-only GETs from inside the dashboard;
// the PDF is the invoice's own pay.stripe.com document. Dates are the UTC day of
// the Stripe creation time; draft invoices (no PDF yet) are skipped with a warning.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { fetchPdfFromNode } from "./download.js";
import { invoiceInput } from "./invoice-input.js";

export const WEBFLOW = {
	host: "webflow.com",
	start: "https://webflow.com/dashboard",
	signIn: "https://webflow.com/login",
};
const STRIPE_DOWNLOAD_HOSTS = ["pay.stripe.com"];
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
// Stripe amounts are in the currency's minor unit except for these currencies.
const ZERO_DECIMAL = new Set([
	"BIF",
	"CLP",
	"DJF",
	"GNF",
	"JPY",
	"KMF",
	"KRW",
	"MGA",
	"PYG",
	"RWF",
	"UGX",
	"VND",
	"VUV",
	"XAF",
	"XOF",
	"XPF",
]);

/** Browser callback: every workspace's invoices through the dashboard's JSON routes. */
export async function readWebflowInvoices(pageSize, maxPages) {
	const get = async (path) => {
		const response = await fetch(path, {
			credentials: "include",
			headers: { accept: "application/json" },
		});
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		if (!response.ok)
			return {
				error: `${path.split("/").slice(0, 3).join("/")} answered ${response.status}`,
			};
		return { body: await response.json() };
	};
	if (
		location.host !== "webflow.com" ||
		/\/login(?:\/|$)/.test(location.pathname)
	)
		return { auth: true };
	const workspaces = await get("/api/workspaces");
	if (workspaces.auth || workspaces.error) return workspaces;
	if (!Array.isArray(workspaces.body?.workspaces))
		return { error: "The Webflow workspace list changed its shape." };
	const out = [];
	let unbilled = 0;
	for (const workspace of workspaces.body.workspaces) {
		const billing = await get(
			`/api/billing/${encodeURIComponent(workspace.billingTarget)}`,
		);
		if (billing.auth || billing.error) return billing;
		const customer = billing.body?.target?.stripe?.customerId;
		if (!customer) {
			unbilled += 1;
			continue;
		}
		let after = "";
		for (let page = 0; ; page += 1) {
			if (page >= maxPages)
				return { error: "The Webflow invoice list did not end." };
			const query = `count=${pageSize}${after ? `&starting_after=${encodeURIComponent(after)}` : ""}`;
			const list = await get(
				`/api/stripe/customers/${encodeURIComponent(customer)}/invoices?${query}`,
			);
			if (list.auth || list.error) return list;
			if (!Array.isArray(list.body?.data))
				return { error: "The Webflow invoice list changed its shape." };
			const data = list.body.data;
			for (const invoice of data) {
				out.push({
					workspace: workspace.slug,
					id: invoice.id,
					number: invoice.number,
					created: invoice.created,
					total: invoice.total,
					currency: invoice.currency,
					status: invoice.status,
					pdf: invoice.invoice_pdf,
				});
			}
			if (!list.body?.has_more || !data.length) break;
			after = data.at(-1).id;
		}
	}
	return { invoices: out, unbilled };
}

/** One Stripe invoice object (as read above) as an invoice row; bad fields fail loudly. */
export function projectWebflow(invoice) {
	const currency = String(invoice.currency || "").toUpperCase();
	const pdf = (() => {
		try {
			return new URL(invoice.pdf);
		} catch {
			return null;
		}
	})();
	if (
		!/^in_\w+$/.test(invoice.id || "") ||
		!Number.isInteger(invoice.created) ||
		!Number.isInteger(invoice.total) ||
		!/^[A-Z]{3}$/.test(currency) ||
		!pdf ||
		pdf.protocol !== "https:" ||
		!STRIPE_DOWNLOAD_HOSTS.includes(pdf.hostname)
	) {
		throw new CommandExecutionError(
			`Webflow invoice ${invoice.number || invoice.id || "?"} lacks an id, date, total, currency or Stripe PDF.`,
		);
	}
	// Stripe invoices from before numbering began carry only their id.
	return {
		number: invoice.number || invoice.id,
		...(invoice.number ? {} : { number_missing: true }),
		date: new Date(invoice.created * 1000).toISOString().slice(0, 10),
		amount: ZERO_DECIMAL.has(currency) ? invoice.total : invoice.total / 100,
		currency,
		status: invoice.status || "",
		workspace: invoice.workspace,
		pdf_url: pdf.href,
	};
}

/** Every invoice of every workspace the signed-in Webflow user can see. */
export async function listWebflowInvoices(page) {
	await page.goto(WEBFLOW.start);
	const result = await page.evaluate(readWebflowInvoices, PAGE_SIZE, MAX_PAGES);
	if (!result || result.auth)
		throw new AuthRequiredError(
			WEBFLOW.host,
			undefined,
			`Please sign in at ${WEBFLOW.signIn}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	const ids = new Set();
	if (result.unbilled)
		console.warn(
			`Skipped ${result.unbilled} Webflow workspace(s) without a billing customer.`,
		);
	const unique = result.invoices.filter(
		(invoice) => !ids.has(invoice.id) && ids.add(invoice.id),
	);
	const drafts = unique.filter((invoice) => invoice.status === "draft");
	if (drafts.length)
		console.warn(`Skipped ${drafts.length} draft Webflow invoice(s).`);
	const rows = unique
		.filter((invoice) => invoice.status !== "draft")
		.map(projectWebflow);
	if (!rows.length) throw new EmptyResultError("vexy-webflow invoices");
	return rows;
}

/** Save one listed invoice PDF, chosen by invoice number or by its listed URL. */
export async function downloadWebflowInvoice(page, args) {
	const { url, number } = invoiceInput(args);
	const invoices = await listWebflowInvoices(page);
	const matches = invoices.filter((invoice) =>
		number ? invoice.number === String(number) : invoice.pdf_url === url,
	);
	if (matches.length > 1)
		throw new ArgumentError(
			"That invoice number appears in more than one workspace; pass --url instead.",
		);
	if (!matches.length)
		throw new ArgumentError("That invoice is not in the Webflow invoice list.");
	return [
		await fetchPdfFromNode(matches[0].pdf_url, args.out, STRIPE_DOWNLOAD_HOSTS),
	];
}

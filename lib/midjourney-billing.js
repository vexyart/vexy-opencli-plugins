// this_file: lib/midjourney-billing.js
// Midjourney invoices: the account page's "View invoices" button opens a Stripe
// customer portal on the vendor's billing host; its history lists every invoice
// (paged by "Load more invoices") with number, amount and status, and links each
// to its Stripe-hosted page, which gives the date. Opening the portal and the
// hosted pages is read-only; nothing in the portal is clicked except the history
// paginator.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { fetchPdfFromNode } from "./download.js";
import { invoiceInput } from "./invoice-input.js";
import { parseMoney } from "./money.js";
import { isStripeInvoiceUrl, toStripePdfUrl } from "./stripe.js";
import { hostedInvoiceDetails } from "./stripe-hosted.js";

export const MIDJOURNEY = {
	host: "www.midjourney.com",
	account: "https://www.midjourney.com/account",
	portalHost: "billing.midjourney.com",
};
const STRIPE_DOWNLOAD_HOSTS = ["pay.stripe.com"];
const POLL_SECONDS = 0.5;
const SETTLE_POLLS = 30;
const MAX_STEPS = 120; // paginator clicks plus half-second waits for it to render
const STATUS =
	/^(?:paid|open|void|uncollectible|draft|refunded|partially refunded)$/i;
const NUMBER = /^[A-Z0-9]+-\d+$/;

/** Browser callback: where we are, and whether the account page offers invoices. */
export function readMidjourneyAccount() {
	const button = [...document.querySelectorAll("button")].find(
		(element) => element.innerText.trim() === "View invoices",
	);
	return {
		host: location.host,
		path: location.pathname,
		login: Boolean(document.querySelector("input[type=password]")),
		invoices: Boolean(button),
	};
}

/** Browser callback: press "View invoices" (it opens the billing portal). */
export function openMidjourneyPortal() {
	const button = [...document.querySelectorAll("button")].find(
		(element) => element.innerText.trim() === "View invoices",
	);
	if (!button) return false;
	button.click();
	return true;
}

/** Browser callback: portal state and the history link. */
export function readPortalState() {
	const history = [...document.querySelectorAll("a[href]")].find((anchor) =>
		/\/invoices$/.test(new URL(anchor.href).pathname),
	);
	return {
		host: location.host,
		path: location.pathname,
		history: history ? history.href : "",
	};
}

/**
 * Browser callback: load the whole history ("Load more invoices" until the portal
 * says "End of results"), then return each row's link and lines.
 */
export async function readPortalHistory(maxSteps) {
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const more = () =>
		[...document.querySelectorAll("button")].find(
			(element) => element.innerText.trim() === "Load more invoices",
		);
	const count = () =>
		document.querySelectorAll('a[href*="invoice.stripe.com"]').length;
	const ended = () => /End of results/i.test(document.body.innerText);
	for (let step = 0; !ended(); step += 1) {
		if (step >= maxSteps)
			return { error: "The invoice history did not reach its end." };
		const button = more();
		if (!button) {
			await sleep(500);
			continue;
		}
		const before = count();
		button.click();
		for (let wait = 0; wait < 20 && count() === before && !ended(); wait += 1)
			await sleep(500);
		if (count() === before && !ended())
			return { error: "The invoice history stopped loading." };
	}
	const rows = [
		...document.querySelectorAll('a[href*="invoice.stripe.com"]'),
	].map((anchor) => ({
		href: anchor.href,
		lines: (anchor.parentElement?.innerText || "")
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean),
	}));
	return { host: location.host, rows, end: ended() };
}

/** Number, amount and status of one portal history row. */
export function projectPortalRow(row) {
	const number = row.lines.find((line) => NUMBER.test(line));
	const status = row.lines.find((line) => STATUS.test(line));
	const money = row.lines.map((line) => parseMoney(line)).find(Boolean);
	if (!number || !money || !isStripeInvoiceUrl(row.href)) {
		throw new CommandExecutionError(
			"A Midjourney invoice row lacks a number, amount or Stripe link.",
		);
	}
	return {
		number,
		amount: money.amount,
		currency: money.currency,
		status: status ?? "",
		href: row.href,
	};
}

async function poll(page, read, done) {
	let state;
	for (let attempt = 0; attempt < SETTLE_POLLS; attempt += 1) {
		state = await page.evaluate(read);
		if (done(state)) return state;
		await page.wait({ time: POLL_SECONDS });
	}
	return state;
}

function signIn() {
	return new AuthRequiredError(
		MIDJOURNEY.host,
		undefined,
		`Please sign in at ${MIDJOURNEY.account}`,
	);
}

/** Every Midjourney invoice with its date from the Stripe-hosted page. */
export async function listMidjourneyInvoices(page) {
	await page.goto(MIDJOURNEY.account);
	const account = await poll(
		page,
		readMidjourneyAccount,
		(state) =>
			state?.invoices || state?.login || state?.host !== MIDJOURNEY.host,
	);
	if (!account?.invoices || account.login || account.host !== MIDJOURNEY.host)
		throw signIn();
	if (!(await page.evaluate(openMidjourneyPortal))) throw signIn();
	const portal = await poll(
		page,
		readPortalState,
		(state) => state?.host === MIDJOURNEY.portalHost && Boolean(state.history),
	);
	if (portal?.host !== MIDJOURNEY.portalHost || !portal.history) {
		throw new CommandExecutionError(
			"The Midjourney billing portal did not open.",
		);
	}
	const history = new URL(portal.history);
	if (history.host !== MIDJOURNEY.portalHost)
		throw new CommandExecutionError("The portal history link left the portal.");
	await page.goto(history.href);
	await poll(
		page,
		readPortalState,
		(state) => state?.host === MIDJOURNEY.portalHost,
	);
	const listed = await page.evaluate(readPortalHistory, MAX_STEPS);
	if (listed?.error) throw new CommandExecutionError(listed.error);
	if (listed?.host !== MIDJOURNEY.portalHost || !listed.end)
		throw new CommandExecutionError(
			"The Midjourney billing portal closed before its history ended.",
		);
	const rows = [
		...new Map(listed.rows.map((row) => [row.href, row])).values(),
	].map(projectPortalRow);
	if (!rows.length) throw new EmptyResultError("vexy-midjourney invoices");
	const out = [];
	for (const row of rows) {
		const details = await hostedInvoiceDetails(page, row.href);
		if (details.number && details.number !== row.number) {
			throw new CommandExecutionError(
				"A Stripe-hosted invoice number differs from the portal row.",
			);
		}
		out.push({
			number: row.number,
			date: details.date,
			amount: row.amount,
			currency: row.currency,
			status: row.status,
			pdf_url: toStripePdfUrl(row.href),
		});
	}
	return out;
}

/** Save one listed invoice PDF, chosen by number or by its listed URL. */
export async function downloadMidjourneyInvoice(page, args) {
	const { url, number } = invoiceInput(args);
	const invoices = await listMidjourneyInvoices(page);
	const match = invoices.find((invoice) =>
		number
			? invoice.number === String(number)
			: invoice.pdf_url === toStripePdfUrl(url),
	);
	if (!match)
		throw new ArgumentError(
			"That invoice is not in the Midjourney invoice list.",
		);
	return [
		await fetchPdfFromNode(match.pdf_url, args.out, STRIPE_DOWNLOAD_HOSTS),
	];
}

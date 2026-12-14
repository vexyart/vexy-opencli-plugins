// this_file: lib/adobe-billing.js
// Adobe team invoices: the Admin Console's own invoice API (bps-il.adobe.io jil-api
// /v2/organizations/<org>/invoices), called from inside the signed-in Admin Console with the
// IMS access token the console keeps in sessionStorage, as the console's own code does. The
// token never leaves the page. The organisation comes from the console's own contracts request.
// The API row id is Adobe's invoice id; the printed document number on the PDF differs, so rows
// carry the id as `number` with `number_missing`. Read-only GETs; list only.
import {
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";

export const ADOBE = {
	host: "adminconsole.adobe.com",
	start: "https://adminconsole.adobe.com/account/billing-history",
};
const POLLS = 15;

/** Browser callback: every invoice of the console's current organisation, or a pending/auth/error state. */
export async function readAdobeInvoices() {
	if (location.host !== "adminconsole.adobe.com") return { auth: true };
	const keys = Object.keys(sessionStorage).filter((name) =>
		name.startsWith("adobeid_ims_access_token/"),
	);
	if (keys.length > 1)
		return {
			error: "The Adobe Admin Console holds more than one sign-in token.",
		};
	const key = keys[0];
	let token = "";
	try {
		token = key
			? JSON.parse(sessionStorage.getItem(key))?.tokenValue || ""
			: "";
	} catch {
		token = "";
	}
	if (!token) return { auth: true };
	const bases = new Set(
		performance
			.getEntriesByType("resource")
			.map((entry) => entry.name)
			.filter((name) =>
				/^https:\/\/bps-il\.adobe\.io\/jil-api\/v2\/organizations\/[^/?#]+@AdobeOrg\/contracts(?:[/?#]|$)/.test(
					name,
				),
			)
			.map((name) => name.slice(0, name.indexOf("/contracts"))),
	);
	if (!bases.size) return { pending: true };
	if (bases.size > 1)
		return {
			error: "The Adobe Admin Console loaded more than one organisation.",
		};
	const [base] = bases;
	let response;
	try {
		response = await fetch(`${base}/invoices`, {
			headers: {
				authorization: `Bearer ${token}`,
				"x-api-key": key.split("/")[1],
				accept: "application/json",
			},
		});
	} catch {
		return { error: "The Adobe invoice API could not be reached." };
	}
	if (response.status === 401 || response.status === 403) return { auth: true };
	if (!response.ok)
		return { error: `The Adobe invoice API answered ${response.status}.` };
	let body;
	try {
		body = await response.json();
	} catch {
		return { error: "The Adobe invoice API changed its shape." };
	}
	if (!Array.isArray(body))
		return { error: "The Adobe invoice API changed its shape." };
	const pageHeader = response.headers.get("x-page-count");
	const totalHeader = response.headers.get("x-total-count");
	if (
		pageHeader === null ||
		pageHeader === undefined ||
		totalHeader === null ||
		totalHeader === undefined
	)
		return { error: "The Adobe invoice API changed its shape." };
	const pages = Number(pageHeader);
	const total = Number(totalHeader);
	if (!Number.isInteger(pages) || pages > 1)
		return { error: "The Adobe invoice API has more than one page." };
	if (!Number.isInteger(total) || total !== body.length)
		return {
			error: `The Adobe invoice API reported ${response.headers.get("x-total-count")} invoices but listed ${body.length}.`,
		};
	return {
		items: body.map((invoice) => ({
			id: invoice.id,
			date: invoice.dates?.invoiceDate,
			start: invoice.dates?.billingStartDate,
			end: invoice.dates?.billingEndDate,
			gross: invoice.total?.amountWithTax,
			net: invoice.total?.amountWithoutTax,
			currency: invoice.currency?.iso3code,
			status: invoice.invoiceStatus,
			type: invoice.documentType,
			pdf: invoice.link?.href,
		})),
	};
}

const day = (value) => /^(\d{4}-\d{2}-\d{2})T/.exec(value || "")?.[1];

/** One invoice as a row; missing fields fail loudly. */
export function projectAdobe(item) {
	const date = day(item.date);
	let pdf = null;
	try {
		pdf = new URL(item.pdf);
	} catch {
		pdf = null;
	}
	if (
		!/^\d+$/.test(String(item.id ?? "")) ||
		!date ||
		!Number.isFinite(item.gross) ||
		!Number.isFinite(item.net) ||
		!/^[A-Z]{3}$/.test(item.currency || "") ||
		!pdf ||
		pdf.protocol !== "https:" ||
		pdf.host !== "anyware.adobe.com"
	) {
		throw new CommandExecutionError(
			`Adobe invoice ${item.id ?? "(no id)"} lacks an id, date, amount, currency or PDF link.`,
		);
	}
	return {
		number: String(item.id),
		date,
		amount: item.gross,
		net: item.net,
		currency: item.currency,
		status: item.status || "",
		type: item.type || "",
		period_start: day(item.start) || "",
		period_end: day(item.end) || "",
		pdf_url: pdf.href,
		number_missing: true,
	};
}

/** Every invoice of the Adobe organisation open in the signed-in Admin Console. */
export async function listAdobeInvoices(page) {
	await page.goto(ADOBE.start);
	let result = { pending: true };
	for (let poll = 0; poll < POLLS && result?.pending; poll += 1) {
		await page.wait({ time: 2 });
		result = await page.evaluate(readAdobeInvoices);
	}
	if (!result || result.auth)
		throw new AuthRequiredError(
			ADOBE.host,
			undefined,
			`Please sign in at ${ADOBE.start}`,
		);
	if (result.pending)
		throw new CommandExecutionError(
			"The Adobe Admin Console did not load its organisation.",
		);
	if (result.error) throw new CommandExecutionError(result.error);
	if (!Array.isArray(result.items))
		throw new CommandExecutionError("The Adobe reader returned no list.");
	const rows = result.items.map(projectAdobe);
	if (new Set(rows.map((row) => row.number)).size !== rows.length)
		throw new CommandExecutionError("Two Adobe invoices share an id.");
	if (!rows.length) throw new EmptyResultError("vexy-adobe invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

// this_file: lib/cloudinary-billing.js
// Cloudinary billing history: the console's gateway route
// gw.console.cloudinary.com/billing/bff/account/document_history lists every
// invoice ("Invoice INVIL-…") and payment receipt ("Receipt CPIL-…") with date,
// amount and a download link on res.cloudinary.com. Read-only GET from inside the
// signed-in console. The console states these amounts in US dollars.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { fetchPdfFromNode } from "./download.js";
import { invoiceInput } from "./invoice-input.js";

export const CLOUDINARY = {
	host: "console.cloudinary.com",
	start: "https://console.cloudinary.com/settings/billing",
	history:
		"https://gw.console.cloudinary.com/billing/bff/account/document_history",
	downloadHosts: ["res.cloudinary.com"],
};
const CURRENCY = "USD";
// Treat a full page as potentially truncated.
export const POSSIBLE_CAP = 30;
const NAME = /^(Invoice|Receipt) ([A-Z]+-\d+)$/;

/** Browser callback: the console's document history. */
export async function readCloudinaryDocuments(url) {
	if (location.host !== "console.cloudinary.com") return { auth: true };
	const response = await fetch(url, {
		credentials: "include",
		headers: { accept: "application/json" },
	});
	if (response.status === 401 || response.status === 403) return { auth: true };
	if (!response.ok)
		return {
			error: `The Cloudinary billing history answered ${response.status}.`,
		};
	return { documents: await response.json() };
}

/** One history entry as a row; an unknown name, date, amount or link fails loudly. */
export function projectCloudinary(document) {
	const name = NAME.exec(document?.name || "");
	const date = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(document?.date || "")?.[1];
	const link = (() => {
		try {
			return new URL(document.linkDownload);
		} catch {
			return null;
		}
	})();
	if (
		!name ||
		!date ||
		!Number.isFinite(document.amount) ||
		!link ||
		link.protocol !== "https:" ||
		!CLOUDINARY.downloadHosts.includes(link.hostname)
	) {
		throw new CommandExecutionError(
			"A Cloudinary billing document lacks a name, date, amount or download link.",
		);
	}
	return {
		number: name[2],
		date,
		amount: document.amount,
		currency: CURRENCY,
		type: name[1].toLowerCase(),
		status: document.status || "",
		pdf_url: link.href,
	};
}

/** Every invoice and receipt in the Cloudinary billing history. */
export async function listCloudinaryDocuments(page) {
	await page.goto(CLOUDINARY.start);
	const result = await page.evaluate(
		readCloudinaryDocuments,
		CLOUDINARY.history,
	);
	if (!result || result.auth)
		throw new AuthRequiredError(
			CLOUDINARY.host,
			undefined,
			`Please sign in at ${CLOUDINARY.start}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	if (!Array.isArray(result.documents))
		throw new CommandExecutionError(
			"The Cloudinary billing history is not a list.",
		);
	const rows = result.documents.map(projectCloudinary);
	if (!rows.length) throw new EmptyResultError("vexy-cloudinary invoices");
	if (rows.length >= POSSIBLE_CAP) {
		console.warn(
			`Cloudinary returned ${rows.length} documents, possibly its cap; older documents may be missing.`,
		);
	}
	return rows;
}

/** Save one listed document, chosen by number or by its listed URL. */
export async function downloadCloudinaryDocument(page, args) {
	const { url, number } = invoiceInput(args);
	const rows = await listCloudinaryDocuments(page);
	const matches = rows.filter((row) =>
		number ? row.number === String(number) : row.pdf_url === url,
	);
	if (matches.length !== 1)
		throw new ArgumentError(
			"That document is not in the Cloudinary billing history.",
		);
	return [
		await fetchPdfFromNode(
			matches[0].pdf_url,
			args.out,
			CLOUDINARY.downloadHosts,
		),
	];
}

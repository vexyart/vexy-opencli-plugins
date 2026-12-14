// this_file: saldeo/read-documents.js
// Saldeo documents from the document search page (the whole archive; the plain document list
// shows only documents still in progress). Each row carries type, number, file name (linking the
// details page), contractor, issue date and "added ... do MM/YYYY" (the accounting month). The
// paginator's "a–b z N" total must equal the rows collected. A row without a file name or contractor
// column opens its details page, read-only.
import { CommandExecutionError } from "@jackwener/opencli/errors";
import { toIsoDate } from "../lib/dates.js";
import {
	navigateSaldeo,
	pollSaldeo,
	requireSaldeo,
	saldeoEvaluate,
} from "./browser.js";
import { DOCUMENTS, SALDEO, SEARCH } from "./selectors.js";

const LIST_PATH = new URL(SALDEO.documentSearchUrl).pathname;
// Details pages load more slowly than the 15-second default.
const DETAIL_SECONDS = 45;

export function readListing(origin, path, detailPath, config) {
	if (location.origin !== origin || location.pathname !== path) return null;
	const text = (row, selector) => {
		const cell = row.querySelector(selector);
		return cell ? cell.textContent.trim().replace(/\s+/g, " ") : null;
	};
	const button = (icon) =>
		[...document.querySelectorAll(config.pageButtons)].find((item) =>
			item.textContent.includes(icon),
		);
	const enabled = (item) =>
		Boolean(
			item &&
				item.tagName === "BUTTON" &&
				!item.disabled &&
				!/--disabled\b/.test(item.className),
		);
	const range = document.querySelector(config.range)?.textContent?.trim() ?? "";
	const rows = new Map();
	for (const row of document.querySelectorAll(config.rows)) {
		const link = row.querySelector(config.fileLink);
		if (!link) continue;
		let destination;
		try {
			destination = new URL(link.getAttribute("href") ?? "", location.href);
		} catch {
			continue;
		}
		const id = destination.searchParams.get("id");
		if (
			destination.origin !== origin ||
			destination.pathname !== detailPath ||
			!/^\d+$/.test(id ?? "") ||
			rows.has(id)
		)
			continue;
		const added = text(row, config.added);
		rows.set(id, {
			doc_id: id,
			href: destination.href,
			number: text(row, config.number),
			date: text(row, config.issued),
			period: /do\s*(\d{2}\/\d{4})\s*$/.exec(added ?? "")?.[1] ?? null,
			type: text(row, config.type),
			contractor: text(row, config.contractor),
			file_name: link.textContent.trim(),
		});
	}
	if (!rows.size && !/(?:^|\D)0\s+(?:of|z)\s+0(?:\D|$)|^0$/.test(range))
		return null;
	return {
		range,
		next: enabled(button(config.next)),
		previous: enabled(button(config.previous)),
		rows: [...rows.values()],
	};
}

function advanceListing(origin, path, pageButtons, icon) {
	if (location.origin !== origin || location.pathname !== path) return false;
	const control = [...document.querySelectorAll(pageButtons)].find((item) =>
		item.textContent.includes(icon),
	);
	if (
		!control ||
		control.tagName !== "BUTTON" ||
		control.disabled ||
		/--disabled\b/.test(control.className)
	)
		return false;
	control.click();
	return true;
}

function readEditor(config) {
	const field = document.querySelector(config.detailContractor);
	const title =
		document.querySelector(config.detailTitle)?.textContent?.trim() ?? "";
	if (!field || !title) return null;
	return {
		contractor: field.value.trim(),
		file_name: /\.[a-z0-9]{2,5}$/i.test(title) ? title : "",
	};
}

function listPage(page, ready = Boolean) {
	return pollSaldeo(
		page,
		readListing,
		[SALDEO.origin, LIST_PATH, SALDEO.documentDetailsPath, SEARCH],
		ready,
		"Saldeo document list",
	);
}

function rowIds(listing) {
	return listing.rows.map((row) => row.doc_id).join(",");
}

async function stepListing(page, listing, icon) {
	const previousIds = rowIds(listing);
	if (
		!(await saldeoEvaluate(
			page,
			advanceListing,
			SALDEO.origin,
			LIST_PATH,
			SEARCH.pageButtons,
			icon,
		))
	) {
		throw new CommandExecutionError(
			"Could not move the Saldeo document paginator.",
		);
	}
	return listPage(
		page,
		(state) => Boolean(state) && rowIds(state) !== previousIds,
	);
}

async function startListing(page) {
	let listing = await listPage(page);
	const visited = new Set();
	while (listing.previous) {
		const ids = rowIds(listing);
		if (visited.has(ids))
			throw new CommandExecutionError(
				"The Saldeo document paginator repeated a page.",
			);
		visited.add(ids);
		listing = await stepListing(page, listing, SEARCH.previous);
	}
	return listing;
}

async function harvestDocuments(page) {
	let listing = await startListing(page);
	const ids = new Set();
	const result = [];
	for (;;) {
		for (const row of listing.rows) {
			if (ids.has(row.doc_id))
				throw new CommandExecutionError(
					"A Saldeo document repeated across pages.",
				);
			ids.add(row.doc_id);
			result.push(row);
		}
		if (!listing.next) break;
		listing = await stepListing(page, listing, SEARCH.next);
	}
	const digits = /\bz\s+([\d\s\u00a0.]+)$/
		.exec((listing.range ?? "").trim())?.[1]
		?.replace(/\D/g, "");
	if (!digits)
		throw new CommandExecutionError(
			"The Saldeo document search total could not be read.",
		);
	if (Number(digits) !== result.length) {
		throw new CommandExecutionError(
			`The Saldeo document search reported ${Number(digits)} documents but listed ${result.length}.`,
		);
	}
	return result;
}

function normalizeDate(value) {
	if (!value) return "";
	const polish = /^(\d{1,2})[.-](\d{1,2})[.-](\d{4})$/.exec(value);
	return (
		(polish && toIsoDate(`${polish[3]}-${polish[2]}-${polish[1]}`)) ||
		toIsoDate(value) ||
		""
	);
}

function normalizePeriod(value) {
	if (!value) return "";
	const direct = /^(\d{4})[-/.](0[1-9]|1[0-2])$/.exec(value);
	const reversed = /^(0[1-9]|1[0-2])[-/.](\d{4})$/.exec(value);
	if (direct) return `${direct[1]}-${direct[2]}`;
	if (reversed) return `${reversed[2]}-${reversed[1]}`;
	return "";
}

export function projectDocument(row, detail) {
	return {
		doc_id: row.doc_id,
		number: row.number ?? "",
		date: normalizeDate(row.date),
		period: normalizePeriod(row.period),
		type: row.type ?? "",
		contractor: row.contractor ?? detail?.contractor ?? "",
		file_name: row.file_name || detail?.file_name || "",
	};
}

/** Every Saldeo document; rows missing a contractor column or file name open their details page. */
export async function readDocuments(page, onlyMissing = false) {
	await requireSaldeo(page, LIST_PATH);
	const listings = await harvestDocuments(page);
	const result = [];
	for (const row of listings) {
		if (onlyMissing && row.contractor) continue;
		let detail = null;
		if (row.contractor === null || !row.file_name) {
			await navigateSaldeo(page, row.href, SALDEO.documentDetailsPath);
			detail = await pollSaldeo(
				page,
				readEditor,
				[DOCUMENTS],
				Boolean,
				"Saldeo document details",
				DETAIL_SECONDS,
			);
		}
		const record = projectDocument(row, detail);
		if (!onlyMissing || !record.contractor) result.push(record);
	}
	return result;
}

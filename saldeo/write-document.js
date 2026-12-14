// this_file: saldeo/write-document.js
import {
	ArgumentError,
	CommandExecutionError,
} from "@jackwener/opencli/errors";
import { navigateSaldeo, saldeoEvaluate } from "./browser.js";
import { DOCUMENTS, SALDEO } from "./selectors.js";
import {
	assertFormPage,
	assertOneShotAvailable,
	fillVerified,
	formUrl,
	guardUnload,
	normalized,
	numericId,
	submitOnce,
	waitFor,
} from "./write-ui.js";

const SUGGESTION_SECONDS = 10;
const BEFORE_SAVE_SETTLE_SECONDS = 2;
const AFTER_SAVE_SETTLE_SECONDS = 2.5;

function supplierValue(selector) {
	return document.querySelector(selector)?.value?.trim() ?? null;
}

function notifySupplierQuery(selector, key) {
	document
		.querySelector(selector)
		?.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
}

function suggestionTexts(selector) {
	return [...document.querySelectorAll(selector)].map((element, index) => ({
		index,
		text: element.getClientRects().length ? element.textContent.trim() : "",
	}));
}

export function exactSuggestion(rows, contractor) {
	const name = normalized(contractor);
	const hits = new Map();
	for (const { index, text } of rows) {
		const row = normalized(text);
		const label = row.replace(/(?:,\s*[^,()]+)?\s*\(\s*\d+\s*\)$/, "").trim();
		// RichFaces duplicates the text in nested rows. Keep the inner row while
		// refusing distinct suggestions that happen to carry the same full name.
		if (row === name || label === name) hits.set(row, index);
	}
	return hits.size === 1 ? hits.values().next().value : null;
}

async function editSupplier(page, text) {
	await fillVerified(page, DOCUMENTS.supplier, text);
	await saldeoEvaluate(
		page,
		notifySupplierQuery,
		DOCUMENTS.supplier,
		Array.from(text).at(-1),
	);
}

function clickSuggestion(selector, index, text) {
	const chosen = document.querySelectorAll(selector)[index];
	if (!chosen?.getClientRects().length || chosen.textContent.trim() !== text)
		return false;
	chosen.click();
	return true;
}

async function selectSuggestion(page, contractor) {
	// The legacy rich autocomplete only used a name prefix for longer labels.
	await editSupplier(page, Array.from(contractor).slice(0, 25).join(""));
	const rows = await waitFor(
		page,
		async () => {
			const result = await saldeoEvaluate(
				page,
				suggestionTexts,
				DOCUMENTS.suggestionRows,
			);
			return result.some((row) => row.text) ? result : null;
		},
		SUGGESTION_SECONDS,
	);
	if (!rows) return null;
	const index = exactSuggestion(rows, contractor);
	return rows.find((row) => row.index === index) ?? null;
}

async function waitForSupplier(page) {
	return waitFor(
		page,
		async () => {
			const value = await saldeoEvaluate(
				page,
				supplierValue,
				DOCUMENTS.supplier,
			);
			return value?.includes("(") ? value : null;
		},
		SUGGESTION_SECONDS,
	);
}

async function waitForQuiet(page) {
	return waitFor(page, () =>
		saldeoEvaluate(
			page,
			(selector) => !document.querySelector(selector),
			DOCUMENTS.progress,
		),
	);
}

async function openDocument(page, url, id) {
	await navigateSaldeo(page, url, SALDEO.documentEditPath);
	await assertFormPage(page, SALDEO.documentEditPath, id);
	const value = await waitFor(page, async () => {
		const supplier = await saldeoEvaluate(
			page,
			supplierValue,
			DOCUMENTS.supplier,
		);
		return supplier === null ? null : { supplier };
	});
	if (!value)
		throw new CommandExecutionError(
			"Saldeo did not show a document supplier field",
		);
	return value.supplier;
}

async function reopenDocument(page, url, id) {
	// OpenCLI reuses an already loaded URL. Leave the local DOM before readback.
	await navigateSaldeo(page, SALDEO.documentsUrl);
	return openDocument(page, url, id);
}

async function saveAndReadback(page, url, id, before, chosen) {
	const unknown = {
		doc_id: id,
		before,
		after: "",
		verified: false,
		outcome: "unknown",
	};
	let saved;
	try {
		saved = await submitOnce(page, DOCUMENTS.save, {
			path: SALDEO.documentEditPath,
			id,
		});
	} catch {
		return unknown;
	}
	if (saved === false) {
		await reopenDocument(page, url, id).catch(() => undefined);
		throw new CommandExecutionError(
			"The Saldeo document save control was not available",
		);
	}
	if (saved !== true) return unknown;
	try {
		await page.sleep(AFTER_SAVE_SETTLE_SECONDS);
		if (!(await waitForQuiet(page))) return unknown;
		const after = await reopenDocument(page, url, id);
		if (normalized(after) !== normalized(chosen)) return { ...unknown, after };
		return { doc_id: id, before, after, verified: true, outcome: "applied" };
	} catch {
		return unknown;
	}
}

async function bindSupplier(page, suggestion) {
	const selected = await saldeoEvaluate(
		page,
		clickSuggestion,
		DOCUMENTS.suggestionRows,
		suggestion.index,
		suggestion.text,
	);
	const chosen = selected && (await waitForSupplier(page));
	if (!chosen)
		throw new CommandExecutionError(
			"Saldeo did not bind the chosen contractor",
		);
	if (!(await waitForQuiet(page))) {
		throw new CommandExecutionError(
			"The contractor refresh did not settle. The document was not saved",
		);
	}
	await page.sleep(BEFORE_SAVE_SETTLE_SECONDS);
	return chosen;
}

function contractorName(value, apply) {
	if (value === undefined && !apply) return null;
	const name = typeof value === "string" ? value.trim() : "";
	if (Array.from(name).length < 3)
		throw new ArgumentError(
			"Provide the exact contractor name (at least three characters)",
		);
	return name;
}

async function observeDocument(page, id, before, name) {
	const verified = Boolean(
		before && name && exactSuggestion([{ index: 0, text: before }], name) === 0,
	);
	const rows = name
		? await saldeoEvaluate(page, suggestionTexts, DOCUMENTS.suggestionRows)
		: [];
	const suggestion_exists = rows.some((row) => row.text)
		? exactSuggestion(rows, name) !== null
		: null;
	return {
		doc_id: id,
		before,
		after: before,
		verified,
		outcome: before ? "unchanged" : "preview",
		suggestion_exists,
	};
}

export async function documentFill(page, { doc_id, contractor, apply }) {
	const id = numericId(doc_id, "doc_id");
	const applying = apply === true;
	const name = contractorName(contractor, applying);
	if (applying) assertOneShotAvailable(page);

	const url = formUrl(SALDEO.documentEditPath, id);
	url.searchParams.set("force", "true");
	// A persistent OpenCLI tab may already be on the form with unsaved edits.
	const before = await reopenDocument(page, url, id);
	if (!applying || before)
		return [await observeDocument(page, id, before, name)];

	const release = await guardUnload(page);
	let editing = true;
	try {
		const suggestion = await selectSuggestion(page, name);
		if (!suggestion) {
			const after = await reopenDocument(page, url, id);
			return [
				{
					doc_id: id,
					before,
					after,
					verified: false,
					outcome: "no_suggestion",
					suggestion_exists: false,
				},
			];
		}
		const chosen = await bindSupplier(page, suggestion);
		editing = false;
		return [await saveAndReadback(page, url, id, before, chosen)];
	} catch (error) {
		if (editing) await reopenDocument(page, url, id).catch(() => undefined);
		throw error;
	} finally {
		await release();
	}
}

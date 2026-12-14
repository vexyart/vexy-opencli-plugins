// this_file: saldeo/read-contractors.js
import { CommandExecutionError } from "@jackwener/opencli/errors";
import {
	navigateSaldeo,
	pollSaldeo,
	requireSaldeo,
	saldeoEvaluate,
	saldeoUrl,
} from "./browser.js";
import { CONTRACTOR_FORM, CONTRACTORS, SALDEO } from "./selectors.js";

const LIST_PATH = new URL(SALDEO.contractorsUrl).pathname;

function readList(path, config) {
	if (location.pathname !== path) return null;
	const host = document.querySelector(config.table);
	const pager = document.querySelector(config.pageInput);
	const size = document.querySelector(config.pageSize);
	if (!host || !pager || !size) return null;
	const labels = [...host.querySelectorAll(config.headers)].map((cell) =>
		cell.getAttribute(config.headerAttribute),
	);
	if (
		!labels.includes(config.columns.name) ||
		!labels.includes(config.columns.short_name)
	)
		return null;
	const rows = [...host.querySelectorAll(config.rows)]
		.map((row, index) => {
			const cells = [...row.querySelectorAll(config.cells)];
			const fields = Object.fromEntries(
				Object.entries(config.columns).map(([field, label]) => [
					field,
					cells[labels.indexOf(label)]?.textContent?.trim() ?? "",
				]),
			);
			const details =
				row.querySelector(config.detailLink)?.getAttribute("href") || null;
			return { ...fields, details, index };
		})
		.filter((row) => row.name || row.short_name || row.nip);
	return {
		page: Number(pager.value || 1),
		pages: Math.max(1, Number(pager.getAttribute("max") || 1)),
		size: Number(/\b\d+\b/.exec(size.textContent)?.[0]),
		rows,
	};
}

function openPageSize(origin, path, selector) {
	if (location.origin !== origin || location.pathname !== path) return false;
	const select = document.querySelector(selector);
	if (!select) return false;
	select.click();
	return true;
}

function choosePageSize(origin, path, config) {
	if (location.origin !== origin || location.pathname !== path) return false;
	const option = [...document.querySelectorAll(config.options)].find(
		(item) => item.textContent.trim() === String(config.pageSizeValue),
	);
	if (!option) return false;
	option.click();
	return true;
}

function setPage(origin, path, selector, number) {
	if (location.origin !== origin || location.pathname !== path) return false;
	const input = document.querySelector(selector);
	if (!input || input.disabled) return false;
	input.focus();
	input.value = String(number);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	input.dispatchEvent(new Event("change", { bubbles: true }));
	input.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "Enter",
			code: "Enter",
			bubbles: true,
		}),
	);
	return true;
}

function clickDetail(origin, path, config, index) {
	if (location.origin !== origin || location.pathname !== path) return false;
	const table = document.querySelector(config.table);
	const link = table
		?.querySelectorAll(config.rows)
		[index]?.querySelector(config.detailLink);
	// Only the archived Angular detail action lacks an href. URLs are validated separately.
	if (!link || link.getAttribute("href")) return false;
	link.click();
	return true;
}

function readDetail(path, editSelector, countrySelectors) {
	if (location.pathname !== path) return null;
	const id = new URLSearchParams(location.search).get("id");
	const countryControl = countrySelectors
		.map((selector) => document.querySelector(selector))
		.find(Boolean);
	if (!id || (!countryControl && !document.querySelector(editSelector)))
		return null;
	return {
		id,
		country: (
			countryControl?.value ||
			countryControl?.textContent ||
			""
		).trim(),
	};
}

function listState(page, ready = Boolean) {
	return pollSaldeo(
		page,
		readList,
		[LIST_PATH, CONTRACTORS],
		ready,
		"Saldeo contractor table",
	);
}

async function setupList(page) {
	const state = await listState(page);
	if (state.size === CONTRACTORS.pageSizeValue) return state;
	if (
		!(await saldeoEvaluate(
			page,
			openPageSize,
			SALDEO.origin,
			LIST_PATH,
			CONTRACTORS.pageSize,
		))
	) {
		throw new CommandExecutionError(
			"Could not open the Saldeo contractor page-size selector.",
		);
	}
	await pollSaldeo(
		page,
		choosePageSize,
		[SALDEO.origin, LIST_PATH, CONTRACTORS],
		Boolean,
		"Saldeo contractor 300-row page size",
	);
	return listState(page, (state) => state?.size === CONTRACTORS.pageSizeValue);
}

function fingerprint(rows) {
	return JSON.stringify(rows);
}

async function gotoListPage(page, state, number) {
	if (state.page === number) return state;
	if (
		!(await saldeoEvaluate(
			page,
			setPage,
			SALDEO.origin,
			LIST_PATH,
			CONTRACTORS.pageInput,
			number,
		))
	) {
		throw new CommandExecutionError(
			"Could not select the next Saldeo contractor page.",
		);
	}
	return listState(
		page,
		(next) =>
			next?.page === number &&
			fingerprint(next.rows) !== fingerprint(state.rows),
	);
}

function contractorLink(value) {
	if (!value) return null;
	const url = saldeoUrl(value, SALDEO.contractorDetailsPath);
	const saldeo_id = url.searchParams.get("id");
	if (!/^\d+$/.test(saldeo_id ?? "")) {
		throw new CommandExecutionError(
			"A Saldeo contractor link lacks a valid record ID.",
		);
	}
	return { saldeo_id, detail_url: url.href };
}

async function restoreListPage(page, target, originalRows) {
	await navigateSaldeo(page, SALDEO.contractorsUrl, LIST_PATH);
	const state = await setupList(page);
	const restored = await gotoListPage(page, state, target);
	if (fingerprint(restored.rows) !== fingerprint(originalRows)) {
		throw new CommandExecutionError(
			"Saldeo contractor rows changed during the scan.",
		);
	}
}

async function detailsFor(page, row, known) {
	if (known) {
		await navigateSaldeo(page, known.detail_url, SALDEO.contractorDetailsPath);
	} else if (
		!(await saldeoEvaluate(
			page,
			clickDetail,
			SALDEO.origin,
			LIST_PATH,
			CONTRACTORS,
			row.index,
		))
	) {
		throw new CommandExecutionError(
			"Could not open a Saldeo contractor detail row.",
		);
	}
	const details = await pollSaldeo(
		page,
		readDetail,
		[SALDEO.contractorDetailsPath, CONTRACTOR_FORM.edit, CONTRACTORS.country],
		Boolean,
		"Saldeo contractor details",
	);
	if (!/^\d+$/.test(details.id) || (known && known.saldeo_id !== details.id)) {
		throw new CommandExecutionError(
			"Saldeo contractor details returned an unexpected ID.",
		);
	}
	const url = new URL(SALDEO.contractorDetailsPath, SALDEO.origin);
	url.searchParams.set("id", details.id);
	return {
		saldeo_id: details.id,
		detail_url: url.href,
		country: details.country || row.country,
	};
}

async function resolveRow(page, row, target, sourceRows, resolveDetails) {
	const { details, index, ...fields } = row;
	const known = contractorLink(details);
	if (!resolveDetails || (known && fields.country)) {
		return { ...fields, saldeo_id: "", detail_url: "", ...known };
	}
	const identity = await detailsFor(page, { ...fields, index }, known);
	await restoreListPage(page, target, sourceRows);
	return { ...fields, ...identity };
}

export async function readContractors(
	page,
	{ match, resolveDetails = true } = {},
) {
	await requireSaldeo(page, LIST_PATH);
	let state = await setupList(page);
	const pages = state.pages;
	if (
		!Number.isSafeInteger(pages) ||
		!Number.isSafeInteger(state.page) ||
		state.page > pages
	) {
		throw new CommandExecutionError(
			"Saldeo returned an invalid contractor paginator.",
		);
	}
	const result = [];
	const ids = new Set();
	for (let number = 1; number <= pages; number++) {
		state = await gotoListPage(page, state, number);
		if (state.pages !== pages)
			throw new CommandExecutionError(
				"The Saldeo contractor page count changed.",
			);
		for (const row of state.rows) {
			if (match && !match(row)) continue;
			const contractor = await resolveRow(
				page,
				row,
				number,
				state.rows,
				resolveDetails,
			);
			if (contractor.saldeo_id && ids.has(contractor.saldeo_id)) {
				throw new CommandExecutionError(
					"A Saldeo contractor repeated across the scan.",
				);
			}
			if (contractor.saldeo_id) ids.add(contractor.saldeo_id);
			result.push(contractor);
		}
	}
	return result;
}

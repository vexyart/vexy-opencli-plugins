// this_file: saldeo/read-table.js
// Read-only Saldeo list pages located by their Polish column headers.
import {
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { toIsoDate } from "../lib/dates.js";
import { parseMoney } from "../lib/money.js";
import { pollSaldeo, requireSaldeo, saldeoEvaluate } from "./browser.js";
import { SALDEO, TABLES } from "./selectors.js";

const MAX_PAGES = 200;

// Browser callback: keep every helper local, OpenCLI serializes the function.
export function readTablePage(
	origin,
	path,
	search,
	config,
	labels,
	required,
	periodPrefix = null,
) {
	// The query carries the list filter (?type=…): a page that dropped it is not the list asked for.
	if (
		location.origin !== origin ||
		location.pathname !== path ||
		location.search !== search
	)
		return null;
	const normalize = (value) =>
		(value ?? "")
			.trim()
			.replace(/\s+/g, " ")
			.toLowerCase()
			.replace(/[:*]$/, "");
	const enabled = (control) =>
		Boolean(
			control &&
				!control.disabled &&
				control.getAttribute("aria-disabled") !== "true" &&
				!/\bdisabled\b/.test(control.className ?? ""),
		);
	// A month-scoped list must name its month: without the heading the page is still loading.
	let period = null;
	if (periodPrefix) {
		const prefix = normalize(periodPrefix);
		// Match the prefix case-insensitively but keep the month as Saldeo writes it.
		const heading = [...document.querySelectorAll(config.heading)]
			.map((item) => (item.textContent ?? "").trim().replace(/\s+/g, " "))
			.find((text) => normalize(text).startsWith(`${prefix} `));
		if (!heading) return null;
		// A hidden, empty counter follows the month in the heading's text ("Grudzień 2026 ()").
		period = heading
			.slice(prefix.length)
			.replace(/\s*\(\s*\)\s*$/, "")
			.trim();
	}
	for (const table of document.querySelectorAll(config.table)) {
		const headerRow = config.headerRow
			? table.querySelector?.(config.headerRow)
			: null;
		const headerCells = headerRow
			? [...headerRow.children]
			: [...table.querySelectorAll(config.headers)];
		const headers = headerCells.map((cell) => normalize(cell.textContent));
		const index = Object.fromEntries(
			Object.entries(labels).map(([field, names]) => [
				field,
				headers.findIndex((header) => names.includes(header)),
			]),
		);
		if (required.some((field) => index[field] < 0)) continue;
		const rows = [];
		let misaligned = false;
		const bodyRows = headerRow
			? [...headerRow.parentElement.children].slice(
					[...headerRow.parentElement.children].indexOf(headerRow) + 1,
				)
			: [...table.querySelectorAll(config.rows)];
		for (const row of bodyRows) {
			const cells = [...row.querySelectorAll(config.cells)];
			if (!cells.length) continue;
			// A row header or a spanning cell would shift every column: refuse the table.
			if (cells.length !== headers.length) {
				misaligned = true;
				break;
			}
			const fields = Object.fromEntries(
				Object.entries(index).map(([field, at]) => [
					field,
					at >= 0
						? (cells[at]?.textContent ?? "").trim().replace(/\s+/g, " ")
						: null,
				]),
			);
			if (required.every((field) => !fields[field])) continue;
			let id = null;
			for (const anchor of row.querySelectorAll("a[href]")) {
				const target = new URL(anchor.getAttribute("href"), location.href);
				const value = target.searchParams.get("id");
				if (target.origin === origin && /^\d+$/.test(value ?? "")) {
					id = value;
					break;
				}
			}
			rows.push({ ...fields, saldeo_id: id });
		}
		if (misaligned) continue;
		const range =
			document.querySelector(config.range)?.textContent?.trim() ?? "";
		return {
			rows,
			range,
			period,
			next: enabled(document.querySelector(config.next)),
			previous: enabled(document.querySelector(config.previous)),
		};
	}
	return null;
}

export function clickPager(origin, path, selector) {
	if (location.origin !== origin || location.pathname !== path) return false;
	const control = document.querySelector(selector);
	if (
		!control ||
		control.disabled ||
		control.getAttribute("aria-disabled") === "true"
	)
		return false;
	control.click();
	return true;
}

const signature = (state) => JSON.stringify(state.rows);

/** Read every page of one Saldeo list. `spec`: { url, labels, required, label }. */
export async function readSaldeoTable(page, spec) {
	const target = new URL(spec.url, SALDEO.origin);
	const path = target.pathname;
	await requireSaldeo(page, path);
	const args = [
		SALDEO.origin,
		path,
		target.search,
		TABLES,
		spec.labels,
		spec.required,
		spec.periodPrefix ?? null,
	];
	const read = (ready = Boolean) =>
		pollSaldeo(page, readTablePage, args, ready, spec.label);
	let state = await read();
	const seen = new Set();
	// Rewind first: Saldeo restores the last viewed page of a list.
	while (state.previous) {
		if (seen.has(signature(state)) || seen.size > MAX_PAGES) {
			throw new CommandExecutionError(
				`The ${spec.label} paginator repeated a page.`,
			);
		}
		seen.add(signature(state));
		const before = signature(state);
		if (
			!(await saldeoEvaluate(
				page,
				clickPager,
				SALDEO.origin,
				path,
				TABLES.previous,
			))
		)
			break;
		state = await read((next) => Boolean(next) && signature(next) !== before);
	}
	const rows = [];
	const visited = new Set();
	for (;;) {
		if (visited.has(signature(state)) || visited.size > MAX_PAGES) {
			throw new CommandExecutionError(
				`The ${spec.label} paginator repeated a page.`,
			);
		}
		visited.add(signature(state));
		rows.push(
			...state.rows.map((row) =>
				state.period ? { ...row, period_label: state.period } : row,
			),
		);
		if (!state.next) break;
		const before = signature(state);
		if (
			!(await saldeoEvaluate(
				page,
				clickPager,
				SALDEO.origin,
				path,
				TABLES.next,
			))
		)
			break;
		state = await read((next) => Boolean(next) && signature(next) !== before);
	}
	if (!rows.length)
		throw new EmptyResultError(
			state.period ? `${spec.label} (${state.period})` : spec.label,
		);
	return rows;
}

export function saldeoDate(value) {
	if (!value) return "";
	const polish = /^(?:od\s+)?(\d{1,2})[.-](\d{1,2})[.-](\d{4})/.exec(
		value.trim(),
	);
	return (
		(polish &&
			toIsoDate(
				`${polish[3]}-${polish[2].padStart(2, "0")}-${polish[1].padStart(2, "0")}`,
			)) ||
		toIsoDate(value) ||
		""
	);
}

export function saldeoPeriod(value) {
	if (!value) return "";
	const direct = /^(\d{4})[-/.](0[1-9]|1[0-2])$/.exec(value.trim());
	const reversed = /^(0[1-9]|1[0-2])[-/.](\d{4})$/.exec(value.trim());
	if (direct) return `${direct[1]}-${direct[2]}`;
	if (reversed) return `${reversed[2]}-${reversed[1]}`;
	return "";
}

/** Amount in a Saldeo cell; Saldeo shows PLN without a symbol unless another currency is named. */
export function saldeoAmount(value, currency = "PLN") {
	const money = parseMoney(value ?? "", currency);
	return money ? money.amount : null;
}

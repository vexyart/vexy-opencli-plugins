// this_file: saldeo/read-ds-month.js
// Saldeo's newer "ds-table" list pages: one div row per item, cells tagged
// qa-id="<field><row id>", a paginator whose icon buttons are told apart by their Material icon,
// and a period filter (previous / label / next) that scopes the list to one month or year.
// Reading other periods steps the filter back and always steps it forward again afterwards.
import {
	ArgumentError,
	CommandExecutionError,
} from "@jackwener/opencli/errors";
import { pollSaldeo, requireSaldeo, saldeoEvaluate } from "./browser.js";
import { DS, SALDEO } from "./selectors.js";

const MAX_PAGES = 200;
const EMPTY_READS = 6;
// Seconds Saldeo needs to save a period change, and forward steps allowed when confirming it.
const SAVE_SECONDS = 4;
const RESTORE_STEPS = 24;

/** Browser callback: the rows of one ds-table page, an empty state, or null while it loads. */
export function readDsPage(
	origin,
	path,
	search,
	config,
	fields,
	linkPath,
	emptyText,
	options = {},
) {
	if (
		location.origin !== origin ||
		location.pathname !== path ||
		location.search !== search
	)
		return null;
	const clean = (value) => (value ?? "").trim().replace(/\s+/g, " ");
	// Material icons put their ligature name ("edit") in textContent: leave it out when asked.
	const text = (cell) => {
		let value = cell.textContent ?? "";
		if (options.icons && typeof cell.querySelectorAll === "function") {
			for (const icon of cell.querySelectorAll(options.icons)) {
				const name = icon.textContent ?? "";
				if (name) value = value.replace(name, " ");
			}
		}
		return clean(value);
	};
	const button = (icon, selector) =>
		selector
			? document.querySelector(selector)
			: [...document.querySelectorAll(config.pageButtons)].find((item) =>
					item.textContent.includes(icon),
				);
	const enabled = (item) =>
		Boolean(
			item &&
				item.tagName === "BUTTON" &&
				!item.disabled &&
				item.getAttribute?.("aria-disabled") !== "true" &&
				!/--disabled\b|mat-mdc-button-disabled(?![\w-])/.test(item.className),
		);
	const period = clean(document.querySelector(config.periodLabel)?.textContent)
		.replace(/\b(?:arrow_drop_down|expand_more)\b/g, "")
		.trim();
	const range = clean(document.querySelector(config.range)?.textContent);
	const rows = [];
	for (const row of document.querySelectorAll(config.rows)) {
		const tagged = [...row.querySelectorAll("[qa-id]")];
		const values = {};
		let key = null;
		for (const [field, prefix] of Object.entries(fields)) {
			const escaped = prefix.replace(
				/[.*+?^$()|[\]\\{}]/g,
				(char) => `\\${char}`,
			);
			const pattern = new RegExp(`^${escaped}(?:-?(\\d+))?$`);
			const cell = tagged.find((element) =>
				pattern.test(element.getAttribute("qa-id")),
			);
			values[field] = cell ? text(cell) : null;
			if (cell && key === null)
				key = pattern.exec(cell.getAttribute("qa-id"))[1] ?? null;
		}
		let id = null;
		// Rows whose links point at other records (a linked document) take their id from the
		// numeric suffix of their qa-id cells instead.
		if (options.qaId) id = key;
		for (const anchor of options.qaId ? [] : row.querySelectorAll("a[href]")) {
			let target;
			try {
				target = new URL(anchor.getAttribute("href"), location.href);
			} catch {
				continue;
			}
			if (
				target.origin === origin &&
				(!linkPath || target.pathname === linkPath) &&
				/^\d+$/.test(target.searchParams.get("id") ?? "")
			) {
				id = target.searchParams.get("id");
				break;
			}
		}
		if (Object.values(values).every((value) => value === null)) continue;
		rows.push({ ...values, saldeo_id: id });
	}
	if (!rows.length) {
		if (emptyText && document.body.innerText.includes(emptyText))
			return {
				rows: [],
				range,
				period,
				next: false,
				previous: false,
				empty: true,
			};
		return null;
	}
	return {
		rows,
		range,
		period,
		next: enabled(button(config.next, config.nextButton)),
		previous: enabled(button(config.previous, config.previousButton)),
	};
}

/** Browser callback: click a paginator icon button or a period filter button. */
export function clickDs(origin, path, selector, icon) {
	if (location.origin !== origin || location.pathname !== path) return false;
	const control = icon
		? [...document.querySelectorAll(selector)].find((item) =>
				item.textContent.includes(icon),
			)
		: document.querySelector(selector);
	if (
		!control ||
		control.disabled ||
		control.getAttribute?.("aria-disabled") === "true"
	)
		return false;
	// Paginator buttons mark a dead end with a --disabled class; the period buttons carry that class
	// even when they work, so only the paginator honours it.
	if (icon && /--disabled\b/.test(control.className)) return false;
	control.click();
	return true;
}

const signature = (state) => `${state.period}|${JSON.stringify(state.rows)}`;

/** Every row of every page of the period shown, rewinding to the first page first. */
export async function readPeriod(
	page,
	read,
	path,
	label,
	requireTotal,
	ds = DS,
) {
	const pager = (icon, selector) =>
		selector ? [selector, null] : [ds.pageButtons, icon];
	let state = await read();
	// An empty-state message can outlive a period change until the new rows arrive: it counts only
	// when it holds over EMPTY_READS reads a second apart.
	for (let attempt = 1; state.empty && attempt < EMPTY_READS; attempt += 1) {
		await new Promise((resolve) => setTimeout(resolve, 1000));
		state = await read();
	}
	const seen = new Set();
	while (state.previous) {
		if (seen.has(signature(state)) || seen.size > MAX_PAGES)
			throw new CommandExecutionError(
				`The ${label} paginator repeated a page.`,
			);
		seen.add(signature(state));
		const before = signature(state);
		if (
			!(await saldeoEvaluate(
				page,
				clickDs,
				SALDEO.origin,
				path,
				...pager(ds.previous, ds.previousButton),
			))
		)
			throw new CommandExecutionError(`Could not move the ${label} paginator.`);
		state = await read((next) => Boolean(next) && signature(next) !== before);
	}
	const rows = [];
	const visited = new Set();
	for (;;) {
		if (visited.has(signature(state)) || visited.size > MAX_PAGES)
			throw new CommandExecutionError(
				`The ${label} paginator repeated a page.`,
			);
		visited.add(signature(state));
		rows.push(
			...state.rows.map((row) => ({ ...row, period_label: state.period })),
		);
		if (!state.next) break;
		const before = signature(state);
		if (
			!(await saldeoEvaluate(
				page,
				clickDs,
				SALDEO.origin,
				path,
				...pager(ds.next, ds.nextButton),
			))
		)
			throw new CommandExecutionError(`Could not move the ${label} paginator.`);
		state = await read((next) => Boolean(next) && signature(next) !== before);
	}
	if (!state.empty && requireTotal) {
		const digits = /\bz\s+([\d\s\u00a0.]+)$/
			.exec((state.range ?? "").trim())?.[1]
			?.replace(/\D/g, "");
		if (!digits)
			throw new CommandExecutionError(`The ${label} total could not be read.`);
		if (Number(digits) !== rows.length)
			throw new CommandExecutionError(
				`The ${label} reported ${Number(digits)} rows but listed ${rows.length}.`,
			);
	}
	return rows;
}

/** The reader and the period stepper of one ds-table page.
 * `spec`: { url, fields, linkPath, emptyText, label, requireTotal (default true), qaId, icons }. */
export async function dsSession(page, spec) {
	const target = new URL(spec.url, SALDEO.origin);
	const path = target.pathname;
	const ds = spec.ds ?? DS;
	await requireSaldeo(page, path);
	const options = { qaId: spec.qaId === true, icons: spec.icons ?? null };
	const args = [
		SALDEO.origin,
		path,
		target.search,
		ds,
		spec.fields,
		spec.linkPath ?? null,
		spec.emptyText ?? null,
		options,
	];
	const read = (ready = Boolean, seconds = 45) =>
		pollSaldeo(page, readDsPage, args, ready, spec.label, seconds);
	// `landed` runs as soon as the click is taken, before the new rows are confirmed, so a step whose
	// reload then times out is still counted (and undone).
	const step = async (selector, landed = () => {}) => {
		const current = await read();
		const before = current.period;
		const beforeRows = JSON.stringify(current.rows);
		if (!before)
			throw new CommandExecutionError(
				`Could not change the ${spec.label} period.`,
			);
		// The period buttons show as disabled while the list loads; retry the click until it lands.
		try {
			await pollSaldeo(
				page,
				clickDs,
				[SALDEO.origin, path, selector, null],
				Boolean,
				`${spec.label} period filter`,
				30,
			);
		} catch {
			throw new CommandExecutionError(
				`Could not change the ${spec.label} period.`,
			);
		}
		landed();
		// Older pages change only the label; their "Pokaż" button then reloads the list.
		if (ds.periodApply) {
			try {
				await pollSaldeo(
					page,
					clickDs,
					[SALDEO.origin, path, ds.periodApply, null],
					Boolean,
					`${spec.label} period filter`,
					30,
				);
			} catch {
				throw new CommandExecutionError(
					`Could not show the ${spec.label} period.`,
				);
			}
		}
		// The label changes before the rows reload: wait for rows that differ too (or an empty state,
		// which readPeriod then confirms over several reads).
		await read(
			(state) =>
				Boolean(state) &&
				Boolean(state.period) &&
				state.period !== before &&
				(state.empty || JSON.stringify(state.rows) !== beforeRows),
		);
	};
	return { target, path, read, step, ds };
}

/** Rows of the period shown and `periods - 1` periods before it; the filter is put back afterwards.
 * `spec`: { url, fields, linkPath, emptyText, label, requireTotal (default true) }. */
export async function readDsList(page, spec, periods = 1) {
	const { target, path, read, step, ds } = await dsSession(page, spec);
	const original = (await read()).period;
	const rows = [];
	const ids = new Set();
	let back = 0;
	const restore = async () => {
		if (!back) return;
		try {
			for (; back > 0; back -= 1) await step(ds.periodNext);
		} catch {
			// confirmPeriod below steps by the labels, whichever way is needed.
		}
		await confirmPeriod(page, target.href, read, step, original, ds);
		back = 0;
	};
	const restoreError = () =>
		new CommandExecutionError(
			`Could not put the ${spec.label} period filter back on ${original}; set it back by hand in Saldeo.`,
		);
	try {
		for (let index = 0; index < periods; index += 1) {
			if (index > 0)
				await step(ds.periodPrevious, () => {
					back += 1;
				});
			for (const row of await readPeriod(
				page,
				read,
				path,
				spec.label,
				spec.requireTotal !== false,
				ds,
			)) {
				if (row.saldeo_id && ids.has(row.saldeo_id))
					throw new CommandExecutionError(
						`A ${spec.label} row repeated across periods.`,
					);
				if (row.saldeo_id) ids.add(row.saldeo_id);
				rows.push(row);
			}
		}
	} catch (error) {
		try {
			await restore();
		} catch {
			// Keep the original error (and its type and hint); only add the restore warning.
			if (error instanceof Error) {
				error.message = `${error.message} ${restoreError().message}`;
				throw error;
			}
			throw new CommandExecutionError(`${error} ${restoreError().message}`);
		}
		throw error;
	}
	try {
		await restore();
	} catch {
		throw restoreError();
	}
	return rows;
}

/** Most months a single read may step the shared period filter away from the month it shows. */
export const MAX_MONTH_STEPS = 24;

/** Rows of one month (YYYY-MM) of a monthly ds-table page. The shared period filter is stepped to
 * that month by its labels, in either direction, and put back on the month it showed afterwards.
 * `hooks.before({ read })` runs once the month shows (e.g. to set a list filter) and
 * `hooks.after({ read })` runs whenever `before` was started, success or not, before the period
 * is restored. Both cleanups run even when one fails; their errors are added to the message. */
export async function readDsMonth(page, spec, month, hooks = {}) {
	const goal = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month ?? "");
	if (!goal) throw new ArgumentError("--month must be YYYY-MM.");
	const wanted = Number(goal[1]) * 12 + Number(goal[2]) - 1;
	const { target, path, read, step, ds } = await dsSession(page, spec);
	const original = (await read()).period;
	const shown = periodIndex(original);
	if (
		shown === null ||
		!POLISH_MONTHS.some((name) => (original ?? "").toLowerCase().includes(name))
	) {
		throw new CommandExecutionError(
			`The ${spec.label} period filter shows no month.`,
		);
	}
	if (Math.abs(wanted - shown) > MAX_MONTH_STEPS) {
		throw new ArgumentError(
			`--month must be within ${MAX_MONTH_STEPS} months of the month Saldeo shows (${original}).`,
		);
	}
	let moved = 0;
	let filtered = false;
	let rows = [];
	let failure = null;
	try {
		for (let guard = 0; guard <= MAX_MONTH_STEPS; guard += 1) {
			const now = periodIndex((await read()).period);
			if (now === wanted) break;
			if (now === null || guard === MAX_MONTH_STEPS)
				throw new CommandExecutionError(
					`Could not reach ${month} on the ${spec.label} period filter.`,
				);
			const back = now > wanted;
			await step(back ? ds.periodPrevious : ds.periodNext, () => {
				moved += back ? -1 : 1;
			});
		}
		if (hooks.before) {
			filtered = true;
			await hooks.before({ read });
		}
		const label = (await read()).period;
		if (periodIndex(label) !== wanted)
			throw new CommandExecutionError(
				`The ${spec.label} period moved away from ${month}.`,
			);
		rows = await readPeriod(
			page,
			read,
			path,
			spec.label,
			spec.requireTotal !== false,
			ds,
		);
		if (rows.some((row) => periodIndex(row.period_label) !== wanted))
			throw new CommandExecutionError(
				`The ${spec.label} period moved away from ${month}.`,
			);
	} catch (error) {
		failure = error;
	}
	const problems = [];
	if (filtered && hooks.after) {
		try {
			await hooks.after({ read });
		} catch (error) {
			problems.push(error instanceof Error ? error.message : String(error));
		}
	}
	if (moved) {
		try {
			for (; moved !== 0; moved += moved < 0 ? 1 : -1)
				await step(moved < 0 ? ds.periodNext : ds.periodPrevious);
		} catch {
			// confirmPeriod below steps by the labels, whichever way is needed.
		}
		try {
			await confirmPeriod(page, target.href, read, step, original, ds);
		} catch {
			problems.push(
				`Could not put the ${spec.label} period filter back on ${original}; set it back by hand in Saldeo.`,
			);
		}
	}
	if (failure) {
		if (problems.length && failure instanceof Error)
			failure.message = `${failure.message} ${problems.join(" ")}`;
		throw failure;
	}
	if (problems.length) throw new CommandExecutionError(problems.join(" "));
	return rows;
}

/** Month names as Saldeo shows them (nominative, lower case). */
export const POLISH_MONTHS = [
	"styczeń",
	"luty",
	"marzec",
	"kwiecień",
	"maj",
	"czerwiec",
	"lipiec",
	"sierpień",
	"wrzesień",
	"październik",
	"listopad",
	"grudzień",
];

/** A period label ("Grudzień 2026", or "2026" on the yearly pages) as a sortable number, or null. */
export function periodIndex(label) {
	const text = (label ?? "").trim().toLowerCase();
	const year = /\b(\d{4})\b/.exec(text)?.[1];
	if (!year) return null;
	const month = POLISH_MONTHS.findIndex((name) => text.includes(name));
	if (month < 0 && text.replace(year, "").trim()) return null;
	return Number(year) * 12 + Math.max(month, 0);
}

/** Saldeo stores the period filter on its side, shared across pages, and saves a change a moment
 * after it shows: reload the page and step toward the original period until it shows again. */
async function confirmPeriod(page, url, read, step, original, ds = DS) {
	const goal = periodIndex(original);
	for (let attempt = 0; attempt <= RESTORE_STEPS; attempt += 1) {
		await page.wait({ time: SAVE_SECONDS });
		await page.goto(url);
		const shown = (await read()).period;
		if (shown === original) return;
		if (attempt === RESTORE_STEPS) break;
		const now = periodIndex(shown);
		// Unreadable labels keep the old behaviour: step forward.
		await step(
			goal !== null && now !== null && now > goal
				? ds.periodPrevious
				: ds.periodNext,
		);
	}
	throw new CommandExecutionError(
		"The period filter did not return to its original period.",
	);
}

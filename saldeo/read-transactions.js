// this_file: saldeo/read-transactions.js
// Read-only: SaldeoSMART's bank transaction list for one month, optionally for one account.
// The period is stepped to the requested month and restored afterwards. For one account,
// follow the transaction links of matching bank statements and check each list's count.
// The filter panel is inspected only to refuse reads with existing filters.
import {
	ArgumentError,
	CommandExecutionError,
} from "@jackwener/opencli/errors";
import { navigateSaldeo, pollSaldeo, saldeoEvaluate } from "./browser.js";
import {
	dsSession,
	periodIndex,
	readDsMonth,
	readPeriod,
} from "./read-ds-month.js";
import { saldeoDate } from "./read-table.js";
import { SALDEO, TRANSACTIONS, TX_DS } from "./selectors.js";

const LABEL = "Saldeo bank transactions";
const FILTER_LABEL = "Saldeo transaction filter";
const FILTER_SECONDS = 15;

// Only ordinalNumber carries a position suffix.
export const TRANSACTION_FIELDS = {
	ordinal: "ordinalNumber",
	operation_date: "operationDate",
	accounting_date: "accountingDate",
	bank_operation_number: "bankOperationNumber",
	description: "description",
	bank_description: "bankOperationDescription",
	contractor: "contractor",
	bank_contractor: "bankOperationContractorName",
	type: "transactionType",
	amount: "transactionAmount",
	links: "transactionLinks",
	after_settlement: "amountAfterSettlement",
	settlement_status: "settlementStatus",
};

export const TRANSACTION_COLUMNS = [
	"kind",
	"month",
	"account",
	"row_id",
	"ordinal",
	"operation_date",
	"accounting_date",
	"bank_ref",
	"description",
	"bank_description",
	"counterparty",
	"contractor",
	"type",
	"amount",
	"currency",
	"linked_document",
	"amount_after_settlement",
	"settlement_status",
	"period",
];

/** "1 234,56 USD" (any space, NBSP or narrow NBSP as thousands separator, a decimal comma, an
 * optional currency) as { amount: '1234.56', currency: 'USD' }, or null. Never a float. */
export function transactionAmount(value) {
	const text = String(value ?? "")
		.replace(/[\s\u00a0\u202f\u2007\u2009]+/g, " ")
		.trim();
	const match =
		/^([+\-\u2212]?)\s*(\d{1,3}(?: \d{3})+|\d+)(?:,(\d{1,2}))?(?:\s*([A-Z]{3}))?$/.exec(
			text,
		);
	if (!match) return null;
	const units = BigInt(match[2].replace(/ /g, "")).toString();
	const cents = (match[3] ?? "").padEnd(2, "0");
	const negative =
		(match[1] === "-" || match[1] === "\u2212") && /[1-9]/.test(units + cents);
	return {
		amount: `${negative ? "-" : ""}${units}.${cents}`,
		currency: match[4] ?? "",
	};
}

// Saldeo shows "Ustaw" (set) in an empty contractor cell and "-" in an empty one.
const unset = (value) => {
	const text = (value ?? "").trim();
	return text === "-" || /^ustaw$/i.test(text) ? "" : text;
};

export function projectTransaction(row, month, account = "") {
	const money = transactionAmount(row.amount);
	const after = transactionAmount(row.after_settlement);
	const bankContractor = unset(row.bank_contractor);
	const contractor = unset(row.contractor);
	return {
		kind: "transaction",
		month,
		account,
		// The bank operation number "(12345678)" is the row's stable id; qa-id suffixes are positions.
		row_id:
			/\((\d+)\)/.exec(String(row.bank_operation_number ?? ""))?.[1] ||
			(row.saldeo_id ?? ""),
		ordinal: row.ordinal ?? "",
		// Imported (MT940) rows carry only the booking date.
		operation_date:
			saldeoDate(row.operation_date) || saldeoDate(row.accounting_date),
		accounting_date: saldeoDate(row.accounting_date),
		bank_ref: unset(row.bank_operation_number),
		description: unset(row.description),
		bank_description: unset(row.bank_description),
		counterparty: bankContractor || contractor,
		contractor,
		type: unset(row.type),
		amount: money?.amount ?? "",
		currency: money?.currency ?? "",
		linked_document: unset(row.links),
		amount_after_settlement: after?.amount ?? "",
		settlement_status: unset(row.settlement_status),
		period: row.period_label ?? "",
	};
}

export function transactionArgs(values = {}) {
	const month = String(values.month ?? "");
	if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
		throw new ArgumentError("--month must be YYYY-MM.");
	const raw =
		values.account === undefined || values.account === null
			? ""
			: String(values.account);
	if (raw && !/^\d{4}$/.test(raw))
		throw new ArgumentError(
			"--account must be the last four digits of the account.",
		);
	return { month, account: raw };
}

// ---------------------------------------------------------------- browser callbacks (self-contained)

/** The bank account field of the filter panel: only whether it is set and its last four digits. */
export function readAccountFilter(origin, path, config) {
	if (location.origin !== origin || location.pathname !== path) return null;
	const digits = (value) => String(value ?? "").replace(/\D/g, "");
	const field = document.querySelector(config.accountInput);
	const input =
		field && /^(INPUT|TEXTAREA)$/.test(field.tagName ?? "")
			? field
			: field && typeof field.querySelector === "function"
				? field.querySelector("input, textarea")
				: null;
	const typed = digits(input?.value);
	const shown = digits(document.querySelector(config.accountText)?.textContent);
	return {
		open: Boolean(input),
		typedSet: typed.length > 0,
		typed: typed.slice(-4),
		shownSet: shown.length > 0,
		shown: shown.slice(-4),
	};
}

/** Press the filter panel's toggle once (the caller first checks that the panel is closed). */
export function clickFilterToggle(origin, path, config) {
	if (location.origin !== origin || location.pathname !== path) return false;
	const button = document.querySelector(config.filterButton);
	if (!button || button.disabled) return false;
	button.click();
	return true;
}

/** Filters of the panel other than the period and the bank account field: counts only.
 * `panel`: whether the panel's controls could be scanned; `set`: controls holding a value
 * (text, a selected option, a ticked box, a radio other than its group's first);
 * `indicator`: an active-filter badge on the toggle or filter chips on the page. */
export function readOtherFilters(origin, path, config) {
	if (location.origin !== origin || location.pathname !== path) return null;
	const field = document.querySelector(config.accountInput);
	const panel =
		field && typeof field.closest === "function"
			? field.closest(config.panel)
			: null;
	const toggle = document.querySelector(config.filterButton);
	const badge =
		toggle && typeof toggle.querySelector === "function"
			? toggle.querySelector(config.badge)
			: null;
	// A badge counts as active when it shows a number above zero or no digits at all (a dot).
	const badgeDigits = String(badge?.textContent ?? "").replace(/\D/g, "");
	const badgeActive =
		Boolean(badge) && (badgeDigits === "" || Number(badgeDigits) > 0);
	const chips = document.querySelectorAll(config.chips).length;
	let controls = 0;
	let set = 0;
	const firstRadio = new Map();
	for (const element of panel ? panel.querySelectorAll(config.controls) : []) {
		if (
			element === field ||
			(field && typeof field.contains === "function" && field.contains(element))
		)
			continue;
		controls += 1;
		const type = String(element.type ?? "").toLowerCase();
		if (type === "radio") {
			const group = element.name ?? "";
			if (!firstRadio.has(group)) firstRadio.set(group, element);
			if (element.checked && firstRadio.get(group) !== element) set += 1;
			continue;
		}
		if (type === "checkbox") {
			if (element.checked) set += 1;
			continue;
		}
		if (/^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName ?? "")) {
			if (String(element.value ?? "").trim()) set += 1;
			continue;
		}
		const shown =
			typeof element.querySelector === "function"
				? element.querySelector(config.selectValue)
				: null;
		if (String(shown?.textContent ?? "").trim()) set += 1;
	}
	return {
		panel: Boolean(panel),
		controls,
		set,
		indicator: badgeActive || chips > 0,
	};
}

/** Browser callback: the statement list ("Lista wyciągów za <month>") as statement ids, the last
 * four digits of each statement's account and its linked-transaction count. Never whole numbers. */
export function readStatementList(origin, path) {
	if (location.origin !== origin || location.pathname !== path) return null;
	const body = document.body?.innerText ?? "";
	const label = /Lista wyciągów za ([^\n]+)/.exec(body)?.[1]?.trim() ?? "";
	const pages = Number(/strona\s*z\s*(\d+)/i.exec(body)?.[1] ?? 0);
	const rows = [...document.querySelectorAll("table tr")];
	const header = rows.find((row) =>
		/Numer konta bankowego/.test(row.textContent ?? ""),
	);
	if (!label || !header) return null;
	const titles = [...header.children].map((cell) =>
		(cell.textContent ?? "").trim(),
	);
	const accountAt = titles.findIndex((title) =>
		/Numer konta bankowego/.test(title),
	);
	const linkedAt = titles.findIndex((title) =>
		/Transakcje powiązane/.test(title),
	);
	const statements = [];
	for (const row of rows) {
		const anchor = row.querySelector('a[href*="detale-wyciagu.htm"]');
		if (!anchor || row === header) continue;
		const id =
			new URL(anchor.getAttribute("href"), location.href).searchParams.get(
				"id",
			) ?? "";
		const account = (row.children[accountAt]?.textContent ?? "")
			.split("[")[0]
			.replace(/\D/g, "");
		const linked = (row.children[linkedAt]?.textContent ?? "").trim();
		const count = /\((\d+)\)/.exec(linked)?.[1];
		statements.push({
			id,
			suffix: account.slice(-4),
			count:
				count === undefined ? (/brak/i.test(linked) ? 0 : null) : Number(count),
		});
	}
	return { label, pages, statements };
}

/** Browser callback: follow a statement's own "Pokaż transakcje" link (matched by its bsId). Saldeo
 * applies the statement filter only on this navigation, not on a typed ?bsId= address. */
export function clickStatementTransactions(origin, id) {
	if (
		location.origin !== origin ||
		location.pathname !== "/firma/detale-wyciagu.htm"
	)
		return false;
	const link = [...document.querySelectorAll('a[href*="bsId="]')].find(
		(anchor) =>
			new URL(anchor.getAttribute("href"), location.href).searchParams.get(
				"bsId",
			) === id,
	);
	if (!link) return false;
	// The link's ng-mousedown handler stores the statement filter; a bare click() skips it.
	for (const type of ["mousedown", "mouseup"])
		link.dispatchEvent(
			new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }),
		);
	link.click();
	return true;
}

/** Browser callback: whether the tab shows this path and query. */
export function atAddress(path, search) {
	return location.pathname === path && location.search === search;
}

/** Rows of one account in the month shown: each of its statements' transactions (the list opened
 * with ?bsId=<statement>), every count checked against the statement list. The account filter of
 * the panel is not used: its field is an autocomplete that does not match account digits. */
async function readAccountStatements(page, spec, account, monthLabel) {
	const listPath = new URL(SALDEO.statementsUrl).pathname;
	await navigateSaldeo(page, SALDEO.statementsUrl, listPath);
	const list = await pollSaldeo(
		page,
		readStatementList,
		[SALDEO.origin, listPath],
		Boolean,
		"Saldeo statement list",
		45,
	);
	if (periodIndex(list.label) !== periodIndex(monthLabel))
		throw new CommandExecutionError(
			`The Saldeo statement list shows ${list.label}, not ${monthLabel}.`,
		);
	if (list.pages !== 1)
		throw new CommandExecutionError(
			"The Saldeo statement list has more than one page; the account read needs all statements on one page.",
		);
	if (list.statements.some((item) => !/^\d+$/.test(item.id)))
		throw new CommandExecutionError("A Saldeo statement row has no id.");
	const rows = [];
	for (const statement of list.statements.filter(
		(item) => item.suffix === account && item.count !== 0,
	)) {
		const url = `${SALDEO.transactionsUrl}?bsId=${statement.id}`;
		await navigateSaldeo(
			page,
			`${SALDEO.origin}/firma/detale-wyciagu.htm?id=${statement.id}&nav=true`,
			"/firma/detale-wyciagu.htm",
		);
		try {
			await pollSaldeo(
				page,
				clickStatementTransactions,
				[SALDEO.origin, statement.id],
				Boolean,
				"Saldeo statement link",
				30,
			);
		} catch {
			throw new CommandExecutionError(
				"Could not open the transactions of a Saldeo statement.",
			);
		}
		const target = new URL(url);
		try {
			await pollSaldeo(
				page,
				atAddress,
				[target.pathname, target.search],
				Boolean,
				"Saldeo statement transactions",
				30,
			);
		} catch {
			throw new CommandExecutionError(
				"The transactions of a Saldeo statement did not open.",
			);
		}
		const session = await dsSession(page, { ...spec, url });
		// The page first renders the whole month, then applies the statement: wait for its total.
		if (statement.count !== null) {
			try {
				await session.read(
					(state) =>
						Boolean(state) &&
						listTotal(state) === statement.count &&
						state.period === monthLabel,
					30,
				);
			} catch {
				throw new CommandExecutionError(
					`A Saldeo statement list did not settle on its ${statement.count} transactions.`,
				);
			}
		}
		const found = await readPeriod(
			page,
			session.read,
			session.path,
			spec.label,
			true,
			spec.ds,
		);
		if (statement.count !== null && found.length !== statement.count) {
			throw new CommandExecutionError(
				`A Saldeo statement lists ${statement.count} transactions but ${found.length} were read.`,
			);
		}
		rows.push(...found);
	}
	await navigateSaldeo(
		page,
		SALDEO.transactionsUrl,
		new URL(SALDEO.transactionsUrl).pathname,
	);
	return rows;
}

// ---------------------------------------------------------------- account filter

function filterCall(page, func) {
	return saldeoEvaluate(
		page,
		func,
		SALDEO.origin,
		new URL(SALDEO.transactionsUrl).pathname,
		TRANSACTIONS,
	);
}

async function openPanel(page) {
	const path = new URL(SALDEO.transactionsUrl).pathname;
	const state = await filterCall(page, readAccountFilter);
	if (state?.open) return state;
	if (!(await filterCall(page, clickFilterToggle)))
		throw new CommandExecutionError(
			"Could not open the account filter of the Saldeo transaction list.",
		);
	try {
		return await pollSaldeo(
			page,
			readAccountFilter,
			[SALDEO.origin, path, TRANSACTIONS],
			(next) => Boolean(next?.open),
			FILTER_LABEL,
			FILTER_SECONDS,
		);
	} catch {
		throw new CommandExecutionError(
			"Could not open the account filter of the Saldeo transaction list.",
		);
	}
}

const isSet = (state) => state.typedSet || state.shownSet;

/** Refuse a read while any filter besides the period is set; touch nothing. */
async function checkOtherFilters(page) {
	const state = await openPanel(page);
	if (isSet(state)) {
		throw new CommandExecutionError(
			"An account filter is already set on the Saldeo transaction list (an earlier run may have stopped); clear it by hand, then run again.",
		);
	}
	const other = await filterCall(page, readOtherFilters);
	if (!other || !other.panel || !(other.controls > 0)) {
		throw new CommandExecutionError(
			"Could not find the filter panel of the Saldeo transaction list, so its other filters cannot be checked; " +
				"nothing was changed. Clear every filter but the period by hand and report the page layout.",
		);
	}
	if (other.indicator || other.set > 0) {
		throw new CommandExecutionError(
			`Other filters are set on the Saldeo transaction list (${other?.set ?? "?"} field(s)${other?.indicator ? ", an active-filter marker" : ""}); ` +
				"clear them by hand, then run again. Nothing was changed.",
		);
	}
	return { account: state, other };
}

/** The "z N" total of the list shown, 0 for the empty state, or null when unreadable. */
export function listTotal(state) {
	if (!state) return null;
	if (state.empty) return 0;
	const digits = /\bz\s+([\d\s\u00a0\u202f.]+)$/
		.exec((state.range ?? "").trim())?.[1]
		?.replace(/\D/g, "");
	return digits ? Number(digits) : null;
}

// ---------------------------------------------------------------- command

export async function readTransactions(page, values = {}) {
	const { month, account } = transactionArgs(values);
	const spec = {
		url: SALDEO.transactionsUrl,
		ds: TX_DS,
		fields: TRANSACTION_FIELDS,
		emptyText: TRANSACTIONS.emptyText,
		label: LABEL,
		qaId: true,
		icons: TRANSACTIONS.icons,
	};
	// What the page showed, echoed in a final summary row for the caller to check.
	const meta = {
		period: "",
		account_applied: "",
		total_unfiltered: null,
		total_filtered: null,
	};
	let accountRows = null;
	const hooks = {
		before: async ({ read }) => {
			const shown = await read();
			meta.period = shown.period ?? "";
			meta.total_unfiltered = listTotal(shown);
			await checkOtherFilters(page);
			if (account) {
				accountRows = await readAccountStatements(
					page,
					spec,
					account,
					meta.period,
				);
				meta.account_applied = account;
				meta.total_filtered = accountRows.length;
				return;
			} else {
				const state = await filterCall(page, readAccountFilter);
				meta.account_applied = state?.shownSet
					? state.shown
					: (state?.typed ?? "");
			}
			const now = await read();
			meta.total_filtered = listTotal(now);
			if (now.period !== meta.period) meta.period = now.period ?? "";
		},
	};
	const monthRows = await readDsMonth(page, spec, month, hooks);
	const rows = (accountRows ?? monthRows).map((row) =>
		projectTransaction(row, month, account),
	);
	const broken = rows.find(
		(row) => !row.row_id || !row.operation_date || !row.amount,
	);
	if (broken)
		throw new CommandExecutionError(
			`Saldeo transaction ${broken.ordinal || "(no number)"} lacks a row id, an operation date or an amount.`,
		);
	const ids = new Set();
	for (const row of rows) {
		if (ids.has(row.row_id))
			throw new CommandExecutionError("A Saldeo transaction row repeated.");
		ids.add(row.row_id);
	}
	return [
		...rows,
		{ kind: "summary", month, account, ...meta, rows: rows.length },
	];
}

/** The bank statements Saldeo lists for one month (--month YYYY-MM): id, account suffix and the
 * number of linked transactions. Steps the shared period filter there and back (read-only). */
export async function readStatementIndex(page, values = {}) {
	const { month } = transactionArgs(values);
	const spec = {
		url: SALDEO.transactionsUrl,
		ds: TX_DS,
		fields: TRANSACTION_FIELDS,
		emptyText: TRANSACTIONS.emptyText,
		label: LABEL,
		qaId: true,
		icons: TRANSACTIONS.icons,
	};
	let found = null;
	const listPath = new URL(SALDEO.statementsUrl).pathname;
	const hooks = {
		before: async ({ read }) => {
			const shown = (await read()).period ?? "";
			await navigateSaldeo(page, SALDEO.statementsUrl, listPath);
			const list = await pollSaldeo(
				page,
				readStatementList,
				[SALDEO.origin, listPath],
				Boolean,
				"Saldeo statement list",
				45,
			);
			if (periodIndex(list.label) !== periodIndex(shown))
				throw new CommandExecutionError(
					`The Saldeo statement list shows ${list.label}, not ${shown}.`,
				);
			if (list.pages > 1)
				throw new CommandExecutionError(
					"The Saldeo statement list has more than one page.",
				);
			found = list.statements;
			await navigateSaldeo(
				page,
				SALDEO.transactionsUrl,
				new URL(SALDEO.transactionsUrl).pathname,
			);
		},
	};
	await readDsMonth(page, spec, month, hooks);
	return (found ?? []).map((item) => ({
		month,
		saldeo_id: item.id,
		account_suffix: item.suffix,
		linked: item.count,
	}));
}

export const saldeoStatementIndexCommand = {
	name: "statement-index",
	description:
		"List the bank statements SaldeoSMART holds for one month (--month YYYY-MM): statement id, account suffix and linked transaction count; the period is restored",
	navigateBefore: SALDEO.transactionsUrl,
	args: [
		{ name: "month", required: true, help: "Month to read, YYYY-MM" },
		{
			name: "timeout",
			type: "int",
			default: 600,
			help: "Command timeout in seconds",
		},
	],
	columns: ["month", "saldeo_id", "account_suffix", "linked"],
	func: readStatementIndex,
};

export const saldeoTransactionCommand = {
	name: "transactions",
	description:
		"Read the bank transactions SaldeoSMART lists for one month (--month YYYY-MM), optionally for one account (--account, its last four digits); refuses while other filters are set; the period is restored; the last row (kind summary) reports the period, account suffix and list totals",
	navigateBefore: SALDEO.transactionsUrl,
	args: [
		{ name: "month", required: true, help: "Month to read, YYYY-MM" },
		{
			name: "account",
			help: "Last four digits of the account to match on bank statements",
		},
		{
			name: "timeout",
			type: "int",
			default: 900,
			help: "Command timeout in seconds",
		},
	],
	columns: TRANSACTION_COLUMNS,
	func: readTransactions,
};

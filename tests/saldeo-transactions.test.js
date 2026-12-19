// this_file: tests/saldeo-transactions.test.js
// Synthetic Saldeo bank transaction list: invented suffixes (0001, 0002), descriptions and amounts.
import { expect, spyOn, test } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { definitions } from "./opencli-fixture.js";

const tx = await import("../saldeo/read-transactions.js");
const { TX_DS, SALDEO, TRANSACTIONS } = await import("../saldeo/selectors.js");
await import("../vexy-saldeo.js");

const NBSP = "\u00a0";
const NNBSP = "\u202f";
const command = () => definitions.get("vexy-saldeo/transactions");

const entry = (id, statement, values) => ({
	statement,
	cells: { bankOperationNumber: `(${id})`, ...values },
});
const cells = (ordinal, date, amount, extra = {}) => ({
	ordinalNumber: String(ordinal),
	operationDate: date,
	accountingDate: date,
	description: `Synthetic payment ${ordinal}`,
	bankOperationDescription: `Example bank text ${ordinal}`,
	contractor: "Ustaw edit",
	bankOperationContractorName: "Example Counterparty",
	transactionType: "Przelew",
	transactionAmount: amount,
	transactionLinks: "-",
	amountAfterSettlement: amount,
	settlementStatus: "Nierozliczona",
	...extra,
});

function makeSite(
	periods,
	{
		start = periods.length - 1,
		total = null,
		preset = "",
		other = {},
		badge = 0,
		noPanel = false,
		pageSize = 100,
		statementMonth,
		pages = 1,
		statements = [],
	} = {},
) {
	const location = new URL(SALDEO.transactionsUrl);
	let current = start;
	let open = false;
	let loaded = start;
	let offset = 0;
	let filtered = null;
	const details = [];
	const pressed = [];
	const panel = {};
	const input = {
		tagName: "INPUT",
		type: "text",
		value: preset,
		closest: (selector) =>
			selector.split(", ").includes(".advanced-filter-content") && !noPanel
				? panel
				: null,
	};
	const date = { tagName: "INPUT", type: "text", value: other.date ?? "" };
	const radios = ["Wszystkie", "Uznania", "Obciążenia"].map((label, index) => ({
		tagName: "INPUT",
		type: "radio",
		name: "direction",
		value: label,
		checked: index === (other.direction ?? 0),
	}));
	const settled = {
		tagName: "INPUT",
		type: "checkbox",
		checked: other.settled === true,
	};
	const select = {
		tagName: "MAT-SELECT",
		querySelector: (selector) =>
			selector === TRANSACTIONS.selectValue && other.type
				? { textContent: other.type }
				: null,
	};
	panel.querySelectorAll = (selector) =>
		selector === TRANSACTIONS.controls
			? [input, date, ...radios, settled, select]
			: [];
	const visible = () =>
		periods[loaded].rows.filter(
			(row) => !filtered || row.statement === filtered,
		);
	const tagged = ({ cells: values }, index) => ({
		querySelectorAll(selector) {
			if (selector === "[qa-id]") {
				return Object.entries(values).map(([prefix, text]) => ({
					getAttribute: () =>
						prefix === "ordinalNumber" ? `ordinalNumber-${index}` : prefix,
					textContent: text,
					querySelectorAll: (inner) =>
						inner === TRANSACTIONS.icons && text.endsWith(" edit")
							? [{ textContent: "edit" }]
							: [],
				}));
			}
			// Two FX legs link the same document: an id taken from links would repeat.
			if (selector === "a[href]")
				return [
					{ getAttribute: () => "/firma/dokumenty/detale-dokumentu.hta?id=77" },
				];
			return [];
		},
	});
	const button = (label, action = () => {}) => ({
		textContent: label,
		disabled: false,
		className: "",
		click() {
			pressed.push(label);
			action();
		},
	});
	const pager = (direction, disabled) => ({
		...button(direction, () => {
			offset += direction === "next" ? pageSize : -pageSize;
		}),
		tagName: "BUTTON",
		textContent: "",
		className: `mat-mdc-paginator-navigation-${direction} mat-mdc-button-disabled${disabled ? "" : "-interactive"}`,
		getAttribute: (name) =>
			name === "aria-disabled" ? String(disabled) : null,
	});
	const detailPath = "/firma/detale-wyciagu.htm";
	const tableRow = (values, id) => ({
		textContent: values.join(" "),
		children: values.map((textContent) => ({ textContent })),
		querySelector: (selector) =>
			id && selector === 'a[href*="detale-wyciagu.htm"]'
				? { getAttribute: () => `${detailPath}?id=${id}` }
				: null,
	});
	const table = [
		tableRow(["Wyciąg", "Numer konta bankowego", "Transakcje powiązane"]),
		...statements.map(([id, suffix, count]) =>
			tableRow(
				[
					id,
					`PL00 … ${suffix} [FL USD X]`,
					count ? `Pokaż (${count})` : "brak",
				],
				id,
			),
		),
	];
	function statementLink(id) {
		const href = `${SALDEO.transactionsUrl}?bsId=${id}`;
		let down = false;
		return {
			getAttribute: () => href,
			dispatchEvent({ type }) {
				pressed.push(type);
				if (type === "mousedown") down = true;
			},
			click() {
				pressed.push(`bsId=${id}`);
				location.href = href;
				filtered = down ? id : null;
				offset = 0;
			},
		};
	}
	const document = {
		body: {
			get innerText() {
				if (location.href === SALDEO.statementsUrl)
					return `Lista wyciągów za ${statementMonth ?? periods[loaded].label}\nstrona z ${pages}`;
				return visible().length ? "" : "Brak wyników";
			},
		},
		querySelector(selector) {
			if (location.pathname !== new URL(SALDEO.transactionsUrl).pathname)
				return null;
			if (selector === TX_DS.periodLabel)
				return { textContent: `${periods[current].label} arrow_drop_down` };
			if (selector === TX_DS.periodPrevious)
				return button("minus", () => {
					current--;
				});
			if (selector === TX_DS.periodNext)
				return button("add", () => {
					current++;
				});
			if (selector === TX_DS.periodApply)
				return button("Pokaż", () => {
					loaded = current;
					offset = 0;
				});
			const size = visible().length;
			if (selector === TX_DS.range)
				return {
					textContent: `${offset + 1} – ${Math.min(offset + pageSize, size)} z ${total ?? size}`,
				};
			if (selector === TX_DS.nextButton)
				return pager("next", offset + pageSize >= size);
			if (selector === TX_DS.previousButton)
				return pager("previous", offset === 0);
			if (selector === TRANSACTIONS.filterButton) {
				return {
					...button("filter-button", () => {
						open = !open;
					}),
					querySelector: (inner) =>
						inner === TRANSACTIONS.badge && badge
							? { textContent: String(badge) }
							: null,
				};
			}
			if (selector === TRANSACTIONS.accountInput) return open ? input : null;
			if (selector === TRANSACTIONS.accountText)
				return {
					textContent: "Numer konta bankowego (z którego pochodzi transakcja)",
				};
			return null;
		},
		querySelectorAll(selector) {
			if (location.href === SALDEO.statementsUrl)
				return selector === "table tr" ? table : [];
			if (location.pathname === detailPath) {
				if (selector === 'a[href*="bsId="]')
					return [statementLink(location.searchParams.get("id"))];
				return selector.includes("button") ? [button("Zapisz zmiany")] : [];
			}
			if (selector === TX_DS.rows)
				return visible()
					.slice(offset, offset + pageSize)
					.map(tagged);
			if (selector.includes("button"))
				return DANGER.map((label) => button(label));
			return [];
		},
	};
	class MouseEvent {
		constructor(type) {
			this.type = type;
		}
	}
	const context = createContext({
		URL,
		RegExp,
		MouseEvent,
		location,
		document,
	});
	return {
		location,
		pressed,
		details,
		get period() {
			return periods[loaded].label;
		},
		get typed() {
			return input.value;
		},
		get date() {
			return date.value;
		},
		async evaluate(fn, ...args) {
			return runInContext(`(${fn.toString()})`, context)(...args);
		},
		async goto(target) {
			location.href = target;
			if (location.pathname === detailPath) details.push(location.search);
			filtered = null;
			offset = 0;
		},
		async wait() {},
	};
}

const DANGER = [
	"Zapisz zmiany",
	"Filtruj",
	"Zapisz",
	"Ustaw",
	"edit",
	"get-movements-button",
	"Nierozliczona",
	"Wyczyść",
];

// Transaction rows and the final summary row.
const split = (rows) => ({
	list: rows.filter((row) => row.kind === "transaction"),
	summary: rows.at(-1),
});

const months = () => [
	{
		label: "Wrzesień 2099",
		rows: [
			entry(501, "11", cells(1, "2099-09-03", `-1${NBSP}234,50 USD`)),
			entry(502, "12", cells(2, "2099-09-04", `5${NNBSP}000,00 USD`)),
			entry(
				503,
				"13",
				cells(3, "2099-09-05", "12,30 EUR", {
					contractor: "Example Partner",
					bankOperationContractorName: "Ustaw",
				}),
			),
		],
	},
	{
		label: "Październik 2099",
		rows: [entry(601, "11", cells(1, "2099-10-01", "-7,00 USD"))],
	},
	{
		label: "Listopad 2099",
		rows: [entry(701, "13", cells(1, "2099-11-02", "1,00 EUR"))],
	},
];

test("amounts keep a decimal comma, any space as thousands separator and the currency, never as floats", () => {
	expect(tx.transactionAmount(`9${NBSP}876,54 USD`)).toEqual({
		amount: "9876.54",
		currency: "USD",
	});
	expect(tx.transactionAmount(`-1${NNBSP}000${NNBSP}000,1 EUR`)).toEqual({
		amount: "-1000000.10",
		currency: "EUR",
	});
	expect(tx.transactionAmount("\u2212 12,34 USD")).toEqual({
		amount: "-12.34",
		currency: "USD",
	});
	expect(tx.transactionAmount("12")).toEqual({ amount: "12.00", currency: "" });
	expect(tx.transactionAmount("-0,00 PLN")).toEqual({
		amount: "0.00",
		currency: "PLN",
	});
	expect(tx.transactionAmount("1.234,00 PLN")).toBeNull();
	expect(tx.transactionAmount("12 34,00 PLN")).toBeNull();
	expect(tx.transactionAmount("-")).toBeNull();
});

test("arguments: a YYYY-MM month and an optional four-digit account suffix", () => {
	// A suffix read as a number loses its leading zeros and is refused rather than guessed.
	expect(() => tx.transactionArgs({ month: "2099-09", account: 1 })).toThrow(
		"--account",
	);
	expect(() => tx.transactionArgs({ month: "2099-9" })).toThrow("--month");
	expect(() =>
		tx.transactionArgs({ month: "2099-09", account: "12345" }),
	).toThrow("--account");
	expect(() =>
		tx.transactionArgs({ month: "2099-09", account: "abcd" }),
	).toThrow("--account");
	expect(tx.transactionArgs({ month: "2099-09", account: "0001" })).toEqual({
		month: "2099-09",
		account: "0001",
	});
});

test("a month two back is read whole, projected, and the period filter is put back", async () => {
	const page = makeSite(months());
	const { list: rows, summary } = split(
		await command().func(page, { month: "2099-09" }),
	);
	expect(rows.map((row) => row.row_id)).toEqual(["501", "502", "503"]);
	expect(summary).toEqual({
		kind: "summary",
		month: "2099-09",
		account: "",
		period: "Wrzesień 2099",
		account_applied: "",
		total_unfiltered: 3,
		total_filtered: 3,
		rows: 3,
	});
	expect(rows[0]).toEqual({
		kind: "transaction",
		month: "2099-09",
		account: "",
		row_id: "501",
		ordinal: "1",
		operation_date: "2099-09-03",
		accounting_date: "2099-09-03",
		bank_ref: "(501)",
		description: "Synthetic payment 1",
		bank_description: "Example bank text 1",
		counterparty: "Example Counterparty",
		contractor: "",
		type: "Przelew",
		amount: "-1234.50",
		currency: "USD",
		linked_document: "",
		amount_after_settlement: "-1234.50",
		settlement_status: "Nierozliczona",
		period: "Wrzesień 2099",
	});
	expect(rows[1]).toMatchObject({ amount: "5000.00", currency: "USD" });
	expect(rows[2]).toMatchObject({
		counterparty: "Example Partner",
		contractor: "Example Partner",
		amount: "12.30",
		currency: "EUR",
	});
	expect(page.period).toBe("Listopad 2099");
	expect(page.pressed.filter((label) => DANGER.includes(label))).toEqual([]);
});

test("a bank reference prefix leaves the bracketed row id intact", async () => {
	const periods = months();
	periods[2].rows[0].cells.bankOperationNumber = "REF-42 (12345678)";
	const [row] = await command().func(makeSite(periods), { month: "2099-11" });
	expect(row).toMatchObject({
		row_id: "12345678",
		bank_ref: "REF-42 (12345678)",
	});
});

test("an imported row falls back to its accounting date", async () => {
	const periods = months();
	periods[2].rows[0].cells.operationDate = "";
	const [row] = await command().func(makeSite(periods), { month: "2099-11" });
	expect(row.operation_date).toBe("2099-11-02");
});

test("the interactive Material next button opens page two", async () => {
	const page = makeSite(months(), { start: 0, pageSize: 2 });
	const { list } = split(await command().func(page, { month: "2099-09" }));
	expect(list.map((row) => row.row_id)).toEqual(["501", "502", "503"]);
	expect(page.pressed).toContain("next");
});

test("Pokaż reloads each selected period including the restored month", async () => {
	const page = makeSite(months());
	const [row] = await command().func(page, { month: "2099-10" });
	expect(row.row_id).toBe("601");
	expect(page.pressed.filter((label) => label !== "filter-button")).toEqual([
		"minus",
		"Pokaż",
		"add",
		"Pokaż",
	]);
	expect(page.period).toBe("Listopad 2099");
});

const accountRead = { month: "2099-09", account: "0001" };

test("one account follows two statements and skips another account and brak", async () => {
	const page = makeSite(months(), {
		statements: [
			["11", "0001", 1],
			["13", "0002", 1],
			["14", "0001", 0],
			["12", "0001", 1],
		],
	});
	const { list: rows, summary } = split(
		await command().func(page, accountRead),
	);
	expect(rows.map((row) => [row.row_id, row.account, row.currency])).toEqual([
		["501", "0001", "USD"],
		["502", "0001", "USD"],
	]);
	expect(summary).toMatchObject({
		period: "Wrzesień 2099",
		account_applied: "0001",
		total_unfiltered: 3,
		total_filtered: 2,
		rows: 2,
	});
	expect(page.details).toEqual(["?id=11&nav=true", "?id=12&nav=true"]);
	expect(page.pressed.filter((label) => /^(mouse|bsId)/.test(label))).toEqual([
		"mousedown",
		"mouseup",
		"bsId=11",
		"mousedown",
		"mouseup",
		"bsId=12",
	]);
	expect(page.location.href).toBe(SALDEO.transactionsUrl);
	expect(page.typed).toBe("");
	expect(page.period).toBe("Listopad 2099");
	expect(page.pressed.filter((label) => DANGER.includes(label))).toEqual([]);
});

test("a statement total that never matches its count does not settle", async () => {
	const page = makeSite(months(), {
		start: 0,
		statements: [["11", "0001", 2]],
	});
	let now = Date.now();
	const clock = spyOn(Date, "now").mockImplementation(() => (now += 31000));
	try {
		await expect(command().func(page, accountRead)).rejects.toThrow(
			"did not settle on its 2 transactions",
		);
		expect(page.pressed).toContain("bsId=11");
	} finally {
		clock.mockRestore();
	}
});

test("a statement list for another month is refused", async () => {
	const page = makeSite(months(), {
		start: 0,
		statementMonth: "Listopad 2099",
	});
	await expect(command().func(page, accountRead)).rejects.toThrow(
		"shows Listopad 2099, not Wrzesień 2099",
	);
});

test("a statement list with multiple pages is refused", async () => {
	const page = makeSite(months(), { start: 0, pages: 2 });
	await expect(command().func(page, accountRead)).rejects.toThrow(
		"more than one page",
	);
});

test("a month without rows for the account gives an empty list, not an error", async () => {
	const page = makeSite(months());
	const { list, summary } = split(
		await command().func(page, { month: "2099-10", account: "0002" }),
	);
	expect(list).toEqual([]);
	expect(summary).toMatchObject({
		account_applied: "0002",
		total_unfiltered: 1,
		total_filtered: 0,
		rows: 0,
	});
	expect(page.typed).toBe("");
	expect(page.period).toBe("Listopad 2099");
});

test("a later month than the one shown is stepped forward and back again", async () => {
	const page = makeSite(months(), { start: 0 });
	const { list: rows } = split(
		await command().func(page, { month: "2099-11" }),
	);
	expect(rows.map((row) => row.row_id)).toEqual(["701"]);
	expect(page.period).toBe("Wrzesień 2099");
	await expect(command().func(page, { month: "2097-01" })).rejects.toThrow(
		"within 24 months",
	);
});

test("an account filter already set is refused and left alone", async () => {
	const page = makeSite(months(), { preset: "0002" });
	await expect(command().func(page, accountRead)).rejects.toThrow(
		"already set",
	);
	expect(page.typed).toBe("0002");
	expect(page.period).toBe("Listopad 2099");
});

test("a failure during the read still restores the period", async () => {
	const page = makeSite(months(), { total: 9 });
	await expect(command().func(page, accountRead)).rejects.toThrow(
		"reported 9 rows",
	);
	expect(page.typed).toBe("");
	expect(page.period).toBe("Listopad 2099");
	expect(page.pressed.filter((label) => DANGER.includes(label))).toEqual([]);
});

test("a row without a parseable amount fails closed without echoing it", async () => {
	const page = makeSite([
		{
			label: "Listopad 2099",
			rows: [entry(9, "11", cells(4, "2099-11-02", "n/a"))],
		},
	]);
	const error = await command()
		.func(page, { month: "2099-11" })
		.catch((caught) => caught);
	expect(error.message).toContain("Saldeo transaction 4 lacks");
	expect(error.message).not.toContain("n/a");
});

test("another filter in the panel stops the read and is left as the owner set it", async () => {
	for (const [options, message] of [
		[{ other: { date: "2099-09-01" } }, "1 field(s)"],
		[{ other: { direction: 2 } }, "1 field(s)"],
		[{ other: { settled: true } }, "1 field(s)"],
		[{ other: { type: "Przelew" } }, "1 field(s)"],
		[{ badge: 2 }, "active-filter marker"],
		[{ badge: "•" }, "active-filter marker"],
		[{ badge: 1, noPanel: true }, "filter panel"],
		[{ noPanel: true }, "filter panel"],
	]) {
		const page = makeSite(months(), options);
		await expect(command().func(page, accountRead)).rejects.toThrow(message);
		expect(page.typed).toBe("");
		expect(page.date).toBe(options.other?.date ?? "");
		expect(page.period).toBe("Listopad 2099");
		expect(page.pressed.filter((label) => DANGER.includes(label))).toEqual([]);
	}
});

test("an unfiltered read refuses other filters too, and a panel it cannot find (fail closed)", async () => {
	await expect(
		command().func(makeSite(months(), { other: { date: "2099-09-01" } }), {
			month: "2099-11",
		}),
	).rejects.toThrow("Other filters");
	const page = makeSite(months(), { noPanel: true });
	await expect(command().func(page, { month: "2099-11" })).rejects.toThrow(
		"filter panel",
	);
	expect(page.period).toBe("Listopad 2099");
});

test("the list total is read from the range label or the empty state", () => {
	expect(tx.listTotal({ range: `1–100 z 1${NBSP}234`, rows: [] })).toBe(1234);
	expect(tx.listTotal({ empty: true, rows: [] })).toBe(0);
	expect(tx.listTotal({ range: "", rows: [] })).toBeNull();
	expect(tx.listTotal(null)).toBeNull();
});

test("the transactions command is read-only", () => {
	expect(command().access).toBe("read");
	expect(command().args.find((arg) => arg.name === "month").required).toBe(
		true,
	);
});

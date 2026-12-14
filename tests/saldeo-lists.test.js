// this_file: tests/saldeo-lists.test.js
// Synthetic Saldeo list pages: invented numbers, names and amounts only.
import { expect, test } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { definitions } from "./opencli-fixture.js";

const { readSaldeoTable, saldeoAmount, saldeoDate, saldeoPeriod } =
	await import("../saldeo/read-table.js");
const lists = await import("../saldeo/read-lists.js");
const { DS, LIST_LABELS, SALDEO, TABLES } = await import(
	"../saldeo/selectors.js"
);
await import("../vexy-saldeo.js");

function cell(text) {
	return { textContent: text };
}

function row(cells, href) {
	return {
		querySelectorAll(selector) {
			if (selector === TABLES.cells) return cells.map(cell);
			if (selector === "a[href]")
				return href ? [{ getAttribute: () => href }] : [];
			return [];
		},
	};
}

// pages: list of row arrays; each page also gets a header row of <th> cells.
function makeSite(
	url,
	headers,
	pages,
	{
		startPage = 0,
		login = false,
		wrap = false,
		dropQuery = false,
		heading = null,
	} = {},
) {
	const location = new URL(url);
	let current = startPage;
	const headerRow = {
		querySelectorAll: (selector) => (selector === TABLES.cells ? [] : []),
	};
	const table = {
		querySelectorAll(selector) {
			if (selector === TABLES.headers) return headers.map(cell);
			if (selector === TABLES.rows) return [headerRow, ...pages[current]];
			return [];
		},
	};
	const control = (step) => ({
		get disabled() {
			return !wrap && (current + step < 0 || current + step >= pages.length);
		},
		getAttribute: () => null,
		className: "",
		click() {
			current = (current + step + pages.length) % pages.length;
		},
	});
	const document = {
		querySelector(selector) {
			if (login && selector === 'input[type="password"]') return {};
			if (selector === TABLES.next) return control(1);
			if (selector === TABLES.previous) return control(-1);
			if (selector === TABLES.range)
				return cell(`${current + 1} z ${pages.length}`);
			return null;
		},
		querySelectorAll(selector) {
			if (selector === TABLES.heading) return heading ? [cell(heading)] : [];
			return selector === TABLES.table ? [table] : [];
		},
	};
	const context = createContext({ URL, location, document });
	const page = {
		location,
		async evaluate(fn, ...args) {
			return runInContext(`(${fn.toString()})`, context)(...args);
		},
		async goto(target) {
			location.href = target;
			if (dropQuery) location.search = "";
		},
		async wait() {},
	};
	return page;
}

const salesHeaders = [
	"Numer",
	"Data wystawienia",
	"Data sprzedaży",
	"Kontrahent",
	"Netto",
	"Brutto",
	"Waluta",
	"Status",
];
const salesPages = [
	[
		row(
			[
				"FV 1/01/2099",
				"05.01.2099",
				"04.01.2099",
				"Example Buyer",
				"1 000,00",
				"1 230,00",
				"PLN",
				"Zapłacona",
			],
			"/firma/faktury/edytuj.hta?id=101",
		),
	],
	[
		row(
			[
				"FV 2/01/2099",
				"06.01.2099",
				"06.01.2099",
				"Other Buyer Inc.",
				"50,00",
				"50,00",
				"USD",
				"Niezapłacona",
			],
			"/firma/faktury/edytuj.hta?id=102",
		),
	],
];

test("readSaldeoTable rewinds a restored page and reads every page once", async () => {
	const page = makeSite(SALDEO.salesInvoicesUrl, salesHeaders, salesPages, {
		startPage: 1,
	});
	const rows = await readSaldeoTable(page, {
		url: SALDEO.salesInvoicesUrl,
		...LIST_LABELS.salesInvoices,
		label: "sales",
	});
	expect(rows.map((r) => r.number)).toEqual(["FV 1/01/2099", "FV 2/01/2099"]);
	expect(rows.map((r) => r.saldeo_id)).toEqual(["101", "102"]);
});

test("a page without the required labels fails closed instead of guessing columns", async () => {
	const page = makeSite(
		SALDEO.salesInvoicesUrl,
		["Coś", "Inne"],
		[[row(["a", "b"])]],
	);
	await expect(
		readSaldeoTable(page, {
			url: SALDEO.salesInvoicesUrl,
			...LIST_LABELS.salesInvoices,
			label: "sales",
		}),
	).rejects.toMatchObject({ code: "TIMEOUT" });
}, 20000);

test("a header with a different cell count than its rows fails closed", async () => {
	const shifted = [
		[
			row([
				"",
				"FV 1/01/2099",
				"05.01.2099",
				"04.01.2099",
				"Example Buyer",
				"1 000,00",
				"1 230,00",
				"PLN",
				"Zapłacona",
			]),
		],
	];
	const page = makeSite(SALDEO.salesInvoicesUrl, salesHeaders, shifted);
	await expect(
		readSaldeoTable(page, {
			url: SALDEO.salesInvoicesUrl,
			...LIST_LABELS.salesInvoices,
			label: "sales",
		}),
	).rejects.toMatchObject({ code: "TIMEOUT" });
}, 20000);

test("a paginator that cycles back to a page already read is refused", async () => {
	const page = makeSite(SALDEO.salesInvoicesUrl, salesHeaders, salesPages, {
		wrap: true,
	});
	await expect(
		readSaldeoTable(page, {
			url: SALDEO.salesInvoicesUrl,
			...LIST_LABELS.salesInvoices,
			label: "sales",
		}),
	).rejects.toThrow("repeated a page");
});

test("an empty list raises an empty-result error", async () => {
	const page = makeSite(SALDEO.tasksUrl, ["Tytuł", "Status"], [[]]);
	await expect(
		definitions.get("vexy-saldeo/tasks").func(page, {}),
	).rejects.toMatchObject({ code: "EMPTY_RESULT" });
});

test("a signed-out browser raises auth-required", async () => {
	const page = makeSite(
		`${SALDEO.origin}/login.htm`,
		salesHeaders,
		salesPages,
		{ login: true },
	);
	await expect(
		definitions.get("vexy-saldeo/statements").func(page, {}),
	).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
});

test("statements keep only the last four account digits", async () => {
	const headers = [
		"Numer wyciągu",
		"Rachunek",
		"Data od",
		"Data do",
		"Saldo początkowe",
		"Saldo końcowe",
		"Waluta",
	];
	const page = makeSite(
		SALDEO.statementsUrl,
		headers,
		[
			[
				row([
					"7/2099",
					"•••• •••• 6789",
					"01.07.2099",
					"31.07.2099",
					"10,00",
					"-5,50",
					"EUR",
				]),
			],
		],
		{ heading: "Lista wyciągów za Lipiec 2099" },
	);
	const [statement] = await definitions
		.get("vexy-saldeo/statements")
		.func(page, {});
	expect(statement).toEqual({
		saldeo_id: "",
		period: "2099-07",
		number: "7/2099",
		name: "",
		added: "",
		account_suffix: "6789",
		date_from: "2099-07-01",
		date_to: "2099-07-31",
		opening: 10,
		closing: -5.5,
		currency: "EUR",
	});
});

test("tasks, cash documents and financial results project their fields", async () => {
	const tasks = makeSite(
		SALDEO.tasksUrl,
		["Tytuł", "Status", "Data utworzenia", "Termin", "Autor", "Wykonawca"],
		[
			[
				row(
					[
						"Brak faktury",
						"Otwarte",
						"02.02.2099",
						"09.02.2099",
						"Biuro",
						"Klient",
					],
					"/firma/zadania/zadanie.hta?id=7",
				),
			],
		],
	);
	expect(await definitions.get("vexy-saldeo/tasks").func(tasks, {})).toEqual([
		{
			saldeo_id: "7",
			title: "Brak faktury",
			status: "Otwarte",
			created: "2099-02-02",
			due: "2099-02-09",
			author: "Biuro",
			assignee: "Klient",
		},
	]);
	const cash = makeSite(
		SALDEO.cashDocumentsUrl,
		["Numer", "Data", "Typ", "Kontrahent", "Kwota"],
		[[row(["KP 1/2099", "03.03.2099", "KP", "Example", "12,34"])]],
		{ heading: "Lista dokumentów kasowych za Marzec 2099" },
	);
	const [document] = await definitions
		.get("vexy-saldeo/cash-documents")
		.func(cash, {});
	expect(document).toMatchObject({ period: "2099-03", amount: 12.34 });
});

test("month-scoped lists name the month they read, and refuse a page without the month heading", async () => {
	const headers = ["Numer", "Data", "Typ", "Kontrahent", "Kwota"];
	const empty = makeSite(SALDEO.cashDocumentsUrl, headers, [[]], {
		heading: "Lista dokumentów kasowych za Grudzień 2099",
	});
	await expect(
		definitions.get("vexy-saldeo/cash-documents").func(empty, {}),
	).rejects.toThrow("Grudzień 2099");
	const unnamed = makeSite(
		SALDEO.cashDocumentsUrl,
		headers,
		[[row(["KP 1/2099", "03.03.2099", "KP", "Example", "12,34"])]],
		{ heading: "Lista dokumentów kasowych za okres" },
	);
	await expect(
		definitions.get("vexy-saldeo/cash-documents").func(unnamed, {}),
	).rejects.toThrow("names no month");
	const missing = makeSite(SALDEO.cashDocumentsUrl, headers, [
		[row(["KP 1/2099", "03.03.2099", "KP", "Example", "12,34"])],
	]);
	await expect(
		definitions.get("vexy-saldeo/cash-documents").func(missing, {}),
	).rejects.toMatchObject({ code: "TIMEOUT" });
	expect(lists.monthOfLabel("grudzień 2099")).toBe("2099-12");
	expect(lists.monthOfLabel("2099")).toBe("");
}, 30000);

test("helpers normalize Polish dates, periods and amounts", () => {
	expect(saldeoDate("1.2.2099")).toBe("2099-02-01");
	expect(saldeoDate("")).toBe("");
	expect(saldeoPeriod("2099/04")).toBe("2099-04");
	expect(saldeoPeriod("kwiecień")).toBe("");
	expect(saldeoAmount("1 234,56 zł")).toBe(1234.56);
	expect(saldeoAmount("n/a")).toBeNull();
});

test("every list command is read-only", () => {
	for (const name of [
		"sales-invoices",
		"statements",
		"cash-documents",
		"tasks",
		"financial-results",
	]) {
		expect(definitions.get(`vexy-saldeo/${name}`).access).toBe("read");
	}
});

// ds-table pages (sales invoices, financial summary): rows of qa-id cells and a period filter.
function makeDsSite(
	url,
	periods,
	{
		start = periods.length - 1,
		emptyText = "",
		dropQuery = false,
		lag = 0,
		unsaved = 0,
		overshoot = 0,
		clicks = Infinity,
	} = {},
) {
	const location = new URL(url);
	let current = start;
	// After a period change the label moves at once but the old rows stay for `lag` reads.
	let shown = start;
	let stale = 0;
	const rowsNow = () => {
		if (stale > 0) {
			stale -= 1;
			return periods[shown].rows;
		}
		shown = current;
		return periods[current].rows;
	};
	const tagged = (cells, id) => ({
		querySelectorAll(selector) {
			if (selector === "[qa-id]")
				return Object.entries(cells).map(([prefix, text]) => ({
					getAttribute: () => `${prefix}${id}`,
					textContent: text,
				}));
			if (selector === "a[href]")
				return [
					{ getAttribute: () => `/firma/detale-faktury.htm?id=${id}&nav=true` },
				];
			return [];
		},
	});
	// `clicks`: how many period clicks work before the buttons stop responding.
	const periodButton = (step) => ({
		disabled: clicks <= 0,
		className: "ds-btn",
		click() {
			clicks -= 1;
			shown = current;
			current += step;
			stale = lag;
		},
	});
	const document = {
		body: {
			get innerText() {
				return periods[current].rows.length ? "" : emptyText;
			},
		},
		querySelector(selector) {
			if (selector === DS.periodLabel)
				return { textContent: `${periods[current].label} arrow_drop_down` };
			if (selector === DS.periodPrevious) return periodButton(-1);
			if (selector === DS.periodNext) return periodButton(1);
			if (selector === DS.range)
				return {
					textContent: `1–${periods[current].rows.length} z ${periods[current].rows.length}`,
				};
			return null;
		},
		querySelectorAll(selector) {
			if (selector === DS.rows)
				return rowsNow().map(([cells, id]) => tagged(cells, id));
			return [];
		},
	};
	const context = createContext({ URL, RegExp, location, document });
	return {
		location,
		get period() {
			return periods[current].label;
		},
		async evaluate(fn, ...args) {
			return runInContext(`(${fn.toString()})`, context)(...args);
		},
		async goto(target) {
			location.href = target;
			if (dropQuery) location.search = "";
			// Saldeo saves a period change a moment later: a reload can bring back the period before it.
			if (unsaved > 0) {
				unsaved -= 1;
				current -= 1;
				shown = current;
			}
			// ...or land one period past it.
			if (overshoot > 0) {
				overshoot -= 1;
				current += 1;
				shown = current;
			}
		},
		async wait() {},
	};
}

const invoice = (number, id, extra = {}) => [
	{
		"invoice-type": "F",
		"invoice-number": number,
		buyer: "Example Buyer",
		"net-value": "1 000,00",
		"gross-walue": "1 230,00",
		"issued-date": "05-01-2099",
		"sales-date": "od 04-01-2099do 04-01-2099",
		"left-to-pay": "0",
		currency: "PLN",
		...extra,
	},
	id,
];

test("sales invoices walk back the months, project ISO dates and amounts, and put the filter back", async () => {
	const page = makeDsSite(
		SALDEO.salesInvoicesUrl,
		[
			{
				label: "Listopad 2099",
				rows: [
					invoice("2/11/2099", 102, {
						"left-to-pay": "50,00",
						currency: "USD",
						"gross-walue": "50,00",
					}),
				],
			},
			{ label: "Grudzień 2099", rows: [] },
		],
		{ emptyText: "Brak wyników W wybranym okresie nie ma dodanych faktur" },
	);
	const rows = await definitions
		.get("vexy-saldeo/sales-invoices")
		.func(page, { type: "all", months: 2 });
	expect(rows).toEqual([
		{
			saldeo_id: "102",
			number: "2/11/2099",
			issue_date: "2099-01-05",
			sale_date: "2099-01-04",
			contractor: "Example Buyer",
			net: 1000,
			gross: 50,
			currency: "USD",
			status: "unpaid",
		},
	]);
	expect(page.period).toBe("Grudzień 2099");
	await expect(
		definitions.get("vexy-saldeo/sales-invoices").func(page, { months: 1 }),
	).rejects.toMatchObject({ code: "EMPTY_RESULT" });
	await expect(
		definitions.get("vexy-saldeo/sales-invoices").func(page, { months: 0 }),
	).rejects.toThrow("--months");
}, 30000);

test("the sales invoice type filter maps to the menu query, rejects unknown types and refuses a dropped query", async () => {
	expect(lists.salesInvoicesUrl("correction")).toBe(
		`${SALDEO.salesInvoicesUrl}?type=K`,
	);
	expect(lists.salesInvoicesUrl("all")).toBe(SALDEO.salesInvoicesUrl);
	expect(() => lists.salesInvoicesUrl("bogus")).toThrow(
		"--type must be one of",
	);
	const page = makeDsSite(SALDEO.salesInvoicesUrl, [
		{ label: "Styczeń 2099", rows: [invoice("1/01/2099", 101)] },
	]);
	const rows = await definitions
		.get("vexy-saldeo/sales-invoices")
		.func(page, { type: "invoice" });
	expect(page.location.search).toBe("?type=F");
	expect(rows.map((row) => row.status)).toEqual(["paid"]);
	const dropped = makeDsSite(
		SALDEO.salesInvoicesUrl,
		[{ label: "Styczeń 2099", rows: [invoice("1/01/2099", 101)] }],
		{ dropQuery: true },
	);
	await expect(
		definitions
			.get("vexy-saldeo/sales-invoices")
			.func(dropped, { type: "correction" }),
	).rejects.toMatchObject({ code: "TIMEOUT" });
}, 60000);

test("financial results map Polish month names to periods of the year shown and skip the total row", async () => {
	const month = (name, id, result) => [
		{
			"financial-settlement-month-": name,
			"financial-settlement-income-": "1 000,00",
			"financial-settlement-cost-": "400,00",
			"financial-settlement-monthly-": result,
			"financial-settlement-cumulatively-": result,
			"financial-settlement-currency-": "PLN",
		},
		id,
	];
	const page = makeDsSite(SALDEO.financialResultsUrl, [
		{
			label: "2099",
			rows: [month("Marzec", 3, "600,00"), month("Suma", 99, "600,00")],
		},
	]);
	expect(
		await definitions.get("vexy-saldeo/financial-results").func(page, {}),
	).toEqual([
		{
			period: "2099-03",
			revenue: 1000,
			costs: 400,
			result: 600,
			cumulative: 600,
			currency: "PLN",
		},
	]);
});

test("rows that outlive a period change are not read as the new month, and an id seen twice fails", async () => {
	const page = makeDsSite(
		SALDEO.salesInvoicesUrl,
		[
			{ label: "Październik 2099", rows: [invoice("1/10/2099", 110)] },
			{ label: "Listopad 2099", rows: [invoice("1/11/2099", 111)] },
		],
		{ lag: 3 },
	);
	const rows = await definitions
		.get("vexy-saldeo/sales-invoices")
		.func(page, { months: 2 });
	expect(rows.map((row) => row.number)).toEqual(["1/11/2099", "1/10/2099"]);
	expect(page.period).toBe("Listopad 2099");
	const repeated = makeDsSite(SALDEO.salesInvoicesUrl, [
		{ label: "Październik 2099", rows: [invoice("1/10/2099", 120)] },
		{ label: "Listopad 2099", rows: [invoice("1/11/2099", 120)] },
	]);
	await expect(
		definitions.get("vexy-saldeo/sales-invoices").func(repeated, { months: 2 }),
	).rejects.toThrow("repeated across periods");
	expect(repeated.period).toBe("Listopad 2099");
}, 60000);

test("a period change Saldeo did not save is stepped forward again after a reload", async () => {
	const page = makeDsSite(
		SALDEO.salesInvoicesUrl,
		[
			{ label: "Październik 2099", rows: [invoice("1/10/2099", 130)] },
			{ label: "Listopad 2099", rows: [invoice("1/11/2099", 131)] },
		],
		{ unsaved: 1 },
	);
	const rows = await definitions
		.get("vexy-saldeo/sales-invoices")
		.func(page, { months: 2 });
	expect(rows).toHaveLength(2);
	expect(page.period).toBe("Listopad 2099");
}, 60000);

test("a reload that lands after the original period is stepped back to it", async () => {
	const page = makeDsSite(
		SALDEO.salesInvoicesUrl,
		[
			{ label: "Październik 2099", rows: [invoice("1/10/2099", 140)] },
			{ label: "Listopad 2099", rows: [invoice("1/11/2099", 141)] },
			{ label: "Grudzień 2099", rows: [invoice("1/12/2099", 142)] },
		],
		{ start: 1, overshoot: 1 },
	);
	const rows = await definitions
		.get("vexy-saldeo/sales-invoices")
		.func(page, { months: 2 });
	expect(rows.map((row) => row.number)).toEqual(["1/11/2099", "1/10/2099"]);
	expect(page.period).toBe("Listopad 2099");
	const { periodIndex } = await import("../saldeo/read-ds.js");
	expect(periodIndex("Grudzień 2099") - periodIndex("Listopad 2099")).toBe(1);
	expect(periodIndex("2099")).toBe(2099 * 12);
	expect(periodIndex("okres")).toBeNull();
}, 60000);

test("a failed walk whose restore also fails says the filter may be left off its period", async () => {
	const page = makeDsSite(
		SALDEO.salesInvoicesUrl,
		[
			{ label: "Październik 2099", rows: [invoice("1/10/2099", 150)] },
			{ label: "Listopad 2099", rows: [invoice("1/11/2099", 150)] },
		],
		{ clicks: 1 },
	);
	const error = await definitions
		.get("vexy-saldeo/sales-invoices")
		.func(page, { months: 2 })
		.catch((caught) => caught);
	expect(error.message).toContain("repeated across periods");
	expect(error.message).toContain("back on Listopad 2099");
	expect(page.period).toBe("Październik 2099");
}, 180000);

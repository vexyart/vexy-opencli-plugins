// this_file: saldeo/read-lists.js
// Read-only Saldeo list commands: sales invoices, bank statements, cash
// documents, office tasks and the monthly financial summary.
// statements, cash documents and tasks are classic tables matched by Polish
// column labels; sales invoices and the financial summary are ds-table pages read by qa-id
// (read-ds.js), scoped by a period filter that is stepped back for --months/--years and put back.
import {
	ArgumentError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { POLISH_MONTHS, readDsList } from "./read-ds.js";
import {
	readSaldeoTable,
	saldeoAmount,
	saldeoDate,
	saldeoPeriod,
} from "./read-table.js";
import { LIST_LABELS, SALDEO, SALES_INVOICE_TYPES } from "./selectors.js";

const currencyOf = (row) =>
	/^[A-Z]{3}$/.test((row.currency ?? "").trim()) ? row.currency.trim() : "PLN";

export function salesInvoicesUrl(type = "all") {
	if (!Object.hasOwn(SALES_INVOICE_TYPES, type)) {
		throw new ArgumentError(
			`--type must be one of: ${Object.keys(SALES_INVOICE_TYPES).join(", ")}`,
		);
	}
	const code = SALES_INVOICE_TYPES[type];
	return code
		? `${SALDEO.salesInvoicesUrl}?type=${code}`
		: SALDEO.salesInvoicesUrl;
}

export function projectSalesInvoice(row) {
	const currency = currencyOf(row);
	const left = saldeoAmount(row.left_to_pay, currency);
	return {
		saldeo_id: row.saldeo_id ?? "",
		number: row.number ?? "",
		issue_date: saldeoDate(row.issue_date),
		sale_date: saldeoDate(row.sale_date),
		contractor: row.contractor ?? "",
		net: saldeoAmount(row.net, currency),
		gross: saldeoAmount(row.gross, currency),
		currency,
		status: row.status ?? (left === null ? "" : left === 0 ? "paid" : "unpaid"),
	};
}

// Sales invoice list cells (qa-id prefixes; "gross-walue" is Saldeo's spelling).
export const SALES_INVOICE_FIELDS = {
	type: "invoice-type",
	number: "invoice-number",
	contractor: "buyer",
	net: "net-value",
	gross: "gross-walue",
	issue_date: "issued-date",
	sale_date: "sales-date",
	left_to_pay: "left-to-pay",
	currency: "currency",
};
const SALES_EMPTY = "W wybranym okresie nie ma dodanych faktur";

// Financial summary cells; one row per month of the year the filter shows, then a "Suma" row.
export const FINANCIAL_FIELDS = {
	month: "financial-settlement-month",
	revenue: "financial-settlement-income",
	costs: "financial-settlement-cost",
	result: "financial-settlement-monthly",
	cumulative: "financial-settlement-cumulatively",
	currency: "financial-settlement-currency",
};

export function projectDsFinancialResult(row) {
	const month = POLISH_MONTHS.indexOf((row.month ?? "").trim().toLowerCase());
	const year = /\b(\d{4})\b/.exec(row.period_label ?? "")?.[1];
	if (month < 0 || !year) return null;
	const currency = currencyOf(row);
	return {
		period: `${year}-${String(month + 1).padStart(2, "0")}`,
		revenue: saldeoAmount(row.revenue, currency),
		costs: saldeoAmount(row.costs, currency),
		result: saldeoAmount(row.result, currency),
		cumulative: saldeoAmount(row.cumulative, currency),
		currency,
	};
}

const periodsArg = (name, help) => ({ name, type: "int", default: 1, help });
function periodCount(values, name, max) {
	const count = Number(values[name] ?? 1);
	if (!Number.isInteger(count) || count < 1 || count > max)
		throw new ArgumentError(
			`--${name} must be a whole number from 1 to ${max}.`,
		);
	return count;
}

/** A month heading ("Grudzień 2026") as YYYY-MM, or '' when it names no month. */
export function monthOfLabel(label) {
	const text = (label ?? "").trim().toLowerCase();
	const year = /\b(\d{4})\b/.exec(text)?.[1];
	const month = POLISH_MONTHS.findIndex((name) => text.includes(name));
	return year && month >= 0
		? `${year}-${String(month + 1).padStart(2, "0")}`
		: "";
}

export function projectStatement(row) {
	const currency = currencyOf(row);
	return {
		saldeo_id: row.saldeo_id ?? "",
		// The month the shared period filter showed when the list was read.
		period: monthOfLabel(row.period_label),
		number: row.number ?? "",
		name: row.name ?? "",
		added: saldeoDate(row.added),
		// Account numbers are private: keep only the last four digits.
		account_suffix: (row.account ?? "").replace(/\D/g, "").slice(-4),
		// The live list has no period or balance columns; older layouts did.
		date_from: saldeoDate(row.date_from),
		date_to: saldeoDate(row.date_to),
		opening: saldeoAmount(row.opening, currency),
		closing: saldeoAmount(row.closing, currency),
		currency,
	};
}

export function projectCashDocument(row) {
	return {
		saldeo_id: row.saldeo_id ?? "",
		period: monthOfLabel(row.period_label),
		number: row.number ?? "",
		date: saldeoDate(row.date),
		type: row.type ?? "",
		contractor: row.contractor ?? "",
		amount: saldeoAmount(row.amount),
	};
}

export function projectTask(row) {
	return {
		saldeo_id: row.saldeo_id ?? "",
		title: row.title ?? "",
		status: row.status ?? "",
		created: saldeoDate(row.created),
		due: saldeoDate(row.due),
		author: row.author ?? "",
		assignee: row.assignee ?? "",
	};
}

export function projectFinancialResult(row) {
	return {
		period: saldeoPeriod(row.period) || (row.period ?? ""),
		revenue: saldeoAmount(row.revenue),
		costs: saldeoAmount(row.costs),
		result: saldeoAmount(row.result),
	};
}

function listCommand({
	name,
	description,
	url,
	spec,
	label,
	project,
	columns,
	args = [],
	urlFor,
}) {
	return {
		name,
		description,
		navigateBefore: url,
		args,
		columns,
		func: async (page, values = {}) => {
			const target = urlFor ? urlFor(values) : url;
			if (urlFor && target !== url) await page.goto(target);
			const rows = (
				await readSaldeoTable(page, { url: target, ...spec, label })
			).map(project);
			if (spec.periodPrefix && rows.some((row) => !row.period))
				throw new CommandExecutionError(`The ${label} heading names no month.`);
			return rows;
		},
	};
}

export const saldeoListCommands = [
	{
		name: "sales-invoices",
		description:
			"Read the sales invoices issued in SaldeoSMART for the month the list shows and the months before it",
		navigateBefore: SALDEO.salesInvoicesUrl,
		args: [
			{
				name: "type",
				default: "all",
				help: `List filter: ${Object.keys(SALES_INVOICE_TYPES).join(", ")}`,
			},
			periodsArg(
				"months",
				"Months to read: the one the list shows, then back one month at a time (the filter is put back)",
			),
			{
				name: "timeout",
				type: "int",
				default: 900,
				help: "Command timeout in seconds",
			},
		],
		columns: [
			"saldeo_id",
			"number",
			"issue_date",
			"sale_date",
			"contractor",
			"net",
			"gross",
			"currency",
			"status",
		],
		func: async (page, values = {}) => {
			const months = periodCount(values, "months", 60);
			const url = salesInvoicesUrl(values.type ?? "all");
			if (url !== SALDEO.salesInvoicesUrl) await page.goto(url);
			const rows = await readDsList(
				page,
				{
					url,
					fields: SALES_INVOICE_FIELDS,
					linkPath: "/firma/detale-faktury.htm",
					emptyText: SALES_EMPTY,
					label: "Saldeo sales invoices",
				},
				months,
			);
			if (!rows.length) throw new EmptyResultError("Saldeo sales invoices");
			const invoices = rows.map(projectSalesInvoice);
			const broken = invoices.find(
				(row) =>
					!row.saldeo_id ||
					!row.number ||
					!row.issue_date ||
					row.gross === null,
			);
			if (broken)
				throw new CommandExecutionError(
					`Saldeo sales invoice ${broken.number || broken.saldeo_id || "(unnamed)"} lacks an id, number, issue date or gross amount.`,
				);
			return invoices;
		},
	},
	listCommand({
		name: "statements",
		description:
			"Read the bank statements SaldeoSMART lists for one month: the month its shared period filter shows (column period)",
		url: SALDEO.statementsUrl,
		spec: LIST_LABELS.statements,
		label: "Saldeo bank statements",
		project: projectStatement,
		columns: [
			"saldeo_id",
			"period",
			"number",
			"name",
			"added",
			"account_suffix",
			"currency",
		],
	}),
	listCommand({
		name: "cash-documents",
		description:
			"Read the cash documents SaldeoSMART lists for one month: the month its shared period filter shows (column period)",
		url: SALDEO.cashDocumentsUrl,
		spec: LIST_LABELS.cashDocuments,
		label: "Saldeo cash documents",
		project: projectCashDocument,
		columns: [
			"saldeo_id",
			"period",
			"number",
			"date",
			"type",
			"contractor",
			"amount",
		],
	}),
	listCommand({
		name: "tasks",
		description: "Read the tasks and requests from the accounting office",
		url: SALDEO.tasksUrl,
		spec: LIST_LABELS.tasks,
		label: "Saldeo tasks",
		project: projectTask,
		columns: [
			"saldeo_id",
			"title",
			"status",
			"created",
			"due",
			"author",
			"assignee",
		],
	}),
	{
		name: "financial-results",
		description:
			"Read the monthly financial summary (revenue, costs, result) of the year the page shows and the years before it",
		navigateBefore: SALDEO.financialResultsUrl,
		args: [
			periodsArg(
				"years",
				"Years to read: the one the page shows, then back one year at a time (the filter is put back)",
			),
		],
		columns: ["period", "revenue", "costs", "result", "cumulative", "currency"],
		func: async (page, values = {}) => {
			const years = periodCount(values, "years", 10);
			// The summary is one page per year with no paginator, so there is no total to check.
			const rows = await readDsList(
				page,
				{
					url: SALDEO.financialResultsUrl,
					fields: FINANCIAL_FIELDS,
					label: "Saldeo financial results",
					requireTotal: false,
				},
				years,
			);
			const months = rows.map(projectDsFinancialResult).filter(Boolean);
			if (!months.length)
				throw new EmptyResultError("Saldeo financial results");
			return months.sort((a, b) => b.period.localeCompare(a.period));
		},
	},
];

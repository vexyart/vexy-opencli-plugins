// this_file: lib/mellow.js
// Mellow (my.mellow.io), a payout service for companies that pay freelancers.
// A client company sees its documents (invoices, reports, acceptance
// certificates) at /documents/?lang=en#reports and its tasks at
// /ftasks?lang=en. UNVERIFIED: written without a signed-in session.
//
// Reading has three separate parts:
// - readMellowPage runs in the browser. It returns raw material only: the JSON
//   bodies of the page's own same-origin requests (re-read with GET) and the
//   text and links of every table or ARIA grid.
// - projectMellowJson turns one JSON record into a row (Node, pure).
// - projectMellowRow turns one table row into a row (Node, pure).
// The JSON path is tried first; the table path is the fallback. Read-only: the
// reader never clicks, and it never re-requests a URL that names a payment,
// cancellation, deletion, approval or sign-out.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { toIsoDate } from "./dates.js";
import { fetchPdfInPage } from "./download.js";
import { invoiceInput } from "./invoice-input.js";
import { parseMoney } from "./money.js";

export const MELLOW = {
	host: "my.mellow.io",
	origin: "https://my.mellow.io",
	tasks: "https://my.mellow.io/ftasks?lang=en",
	documents: (tab) => `https://my.mellow.io/documents/?lang=en#${tab}`,
	downloadHosts: ["my.mellow.io"],
	// UNVERIFIED: path words of the page's own JSON requests worth re-reading.
	hints: {
		documents: ["document", "report", "invoice", "act", "closing"],
		tasks: ["task"],
	},
	waitSeconds: 15,
};
const TAB = /^[a-z][a-z-]{0,30}$/;
const SOURCES = ["auto", "api", "dom"];

/**
 * Browser callback; OpenCLI serializes it, so it uses only its arguments.
 * Returns { auth } or { api: [{ path, body }], tables: [{ headers, rows }] }.
 */
export async function readMellowPage(host, hints, seconds) {
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const text = (node) => (node?.textContent ?? "").trim().replace(/\s+/g, " ");
	const signedOut = () =>
		location.host !== host ||
		/\/(?:login|sign-?in|auth)(?:\/|$)/i.test(location.pathname) ||
		Boolean(document.querySelector('input[type="password"]'));
	const unsafe =
		/\/(?:logout|sign-?out|delete|remove|cancel|pay|payment|approve|confirm)(?:[/?.]|$)/i;
	const requests = () =>
		[
			...new Set(
				performance
					.getEntriesByType("resource")
					.filter((entry) =>
						["fetch", "xmlhttprequest"].includes(entry.initiatorType),
					)
					.map((entry) => entry.name),
			),
		].filter((name) => {
			let url;
			try {
				url = new URL(name);
			} catch {
				return false;
			}
			const path = url.pathname.toLowerCase();
			return (
				url.origin === location.origin &&
				!unsafe.test(path) &&
				!/\.(?:pdf|js|css|png|svg|woff2?)$/.test(path) &&
				hints.some((hint) => path.includes(hint))
			);
		});
	const grids = () => {
		const found = [];
		for (const table of document.querySelectorAll("table")) {
			const rows = [...table.querySelectorAll("tr")];
			const head = rows.find((row) => row.querySelector("th")) ?? rows[0];
			if (!head) continue;
			found.push({
				head,
				rows: rows.filter((row) => row !== head),
				cell: "th,td",
			});
		}
		const ariaRows = [...document.querySelectorAll('[role="row"]')];
		const ariaHead = ariaRows.find((row) =>
			row.querySelector('[role="columnheader"]'),
		);
		if (ariaHead)
			found.push({
				head: ariaHead,
				rows: ariaRows.filter((row) => row !== ariaHead),
				cell: '[role="columnheader"],[role="cell"],[role="gridcell"]',
			});
		return found.map(({ head, rows, cell }) => ({
			headers: [...head.querySelectorAll(cell)].map(text),
			rows: rows.map((row) => ({
				cells: [...row.querySelectorAll(cell)].map(text),
				links: [...row.querySelectorAll("a[href]")].map((link) => ({
					href: link.href,
					text: text(link),
				})),
			})),
		}));
	};
	for (let waited = 0; ; waited += 500) {
		if (signedOut()) return { auth: true };
		const ready =
			requests().length > 0 || grids().some((grid) => grid.rows.length);
		if (ready || waited >= seconds * 1000) break;
		await sleep(500);
	}
	const api = [];
	for (const url of requests().slice(0, 12)) {
		let response;
		try {
			response = await fetch(url, {
				method: "GET",
				credentials: "include",
				headers: { accept: "application/json" },
			});
		} catch {
			continue;
		}
		if (response.status === 401 || response.status === 403)
			return { auth: true };
		const type = response.headers.get("content-type") || "";
		if (!response.ok || !type.includes("json")) continue;
		try {
			api.push({ path: new URL(url).pathname, body: await response.json() });
		} catch {}
	}
	return { api, tables: grids() };
}

const lower = (value) =>
	String(value)
		.toLowerCase()
		.replace(/[\s_-]/g, "");

/** The first non-empty value under any alias, matched case- and separator-insensitively. */
function pick(record, aliases) {
	const keys = new Map(Object.keys(record).map((key) => [lower(key), key]));
	for (const alias of aliases) {
		const key = keys.get(lower(alias));
		const value = key === undefined ? undefined : record[key];
		if (value !== undefined && value !== null && value !== "") return value;
	}
	return undefined;
}

const FIELDS = {
	number: [
		"number",
		"documentNumber",
		"docNumber",
		"invoiceNumber",
		"reportNumber",
		"actNumber",
		"name",
		"title",
	],
	id: ["id", "uuid", "documentId", "taskId"],
	date: [
		"date",
		"documentDate",
		"issuedAt",
		"issueDate",
		"createdAt",
		"created",
		"periodEnd",
		"dateTo",
	],
	amount: ["amount", "sum", "total", "totalAmount", "value", "price"],
	currency: ["currency", "currencyCode", "currencyIso"],
	type: ["type", "documentType", "docType", "kind", "category"],
	title: ["title", "name", "subject", "description"],
	status: ["status", "state"],
	link: [
		"pdfUrl",
		"pdf",
		"downloadUrl",
		"fileUrl",
		"file",
		"url",
		"link",
		"href",
	],
};

/** invoice, report, certificate or document, from English or Russian wording. */
export function classifyMellowType(...texts) {
	const text = texts.filter(Boolean).join(" ").toLowerCase();
	if (/invoice|сч[её]т/.test(text)) return "invoice";
	if (/certificate|\bact\b|акт/.test(text)) return "certificate";
	if (/report|отч[её]т/.test(text)) return "report";
	return "document";
}

/** A Mellow download link, absolute and on an allowed host, or null. */
export function mellowLink(value) {
	const raw =
		value && typeof value === "object" ? (value.url ?? value.href) : value;
	if (typeof raw !== "string" || !raw.trim()) return null;
	let url;
	try {
		url = new URL(raw, MELLOW.origin);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username || url.password) return null;
	return MELLOW.downloadHosts.includes(url.hostname) ? url.href : null;
}

/** An ISO date from a single date or a "from – to" period (its end). */
export function mellowDate(value) {
	if (typeof value !== "string") return null;
	const direct = toIsoDate(value);
	if (direct) return direct;
	const parts = value.split(/\s+[–—-]\s+|\s*[–—]\s*/);
	return parts.length > 1 ? toIsoDate(parts.at(-1)) : null;
}

function money(amount, currency) {
	const code =
		typeof currency === "string" && /^[A-Za-z]{3}$/.test(currency.trim())
			? currency.trim().toUpperCase()
			: undefined;
	if (typeof amount === "number" && Number.isFinite(amount))
		return { amount, currency: code ?? "" };
	if (amount && typeof amount === "object")
		return money(
			pick(amount, ["amount", "value", "sum"]),
			pick(amount, FIELDS.currency) ?? currency,
		);
	const parsed = parseMoney(amount, code);
	return parsed ?? { amount: null, currency: code ?? "" };
}

/** True when a JSON record carries something to download or a number and a date. */
function documentLike(record) {
	return (
		record &&
		typeof record === "object" &&
		!Array.isArray(record) &&
		(pick(record, FIELDS.link) !== undefined ||
			(pick(record, FIELDS.number) !== undefined &&
				pick(record, FIELDS.date) !== undefined))
	);
}

/** One JSON document record as a row; a missing number, date or link fails loudly. */
export function projectMellowJson(record) {
	const number = pick(record, FIELDS.number) ?? pick(record, FIELDS.id);
	const date = mellowDate(String(pick(record, FIELDS.date) ?? ""));
	const pdf_url = mellowLink(pick(record, FIELDS.link));
	if (number === undefined || typeof number === "object" || !date || !pdf_url)
		throw new CommandExecutionError(
			"A Mellow document lacks a number, a date or a download link on my.mellow.io.",
		);
	const title = String(pick(record, FIELDS.title) ?? "");
	const rawType = pick(record, FIELDS.type);
	const { amount, currency } = money(
		pick(record, FIELDS.amount),
		pick(record, FIELDS.currency),
	);
	return {
		number: String(number),
		date,
		type: classifyMellowType(
			typeof rawType === "string" ? rawType : "",
			title,
			String(number),
		),
		title,
		amount,
		currency,
		status: String(pick(record, FIELDS.status) ?? ""),
		pdf_url,
		source: "api",
	};
}

/** Every array of objects in a JSON body, at most five levels deep. */
export function recordArrays(body, depth = 0) {
	if (depth > 5 || !body || typeof body !== "object") return [];
	if (Array.isArray(body)) {
		const objects = body.filter(
			(item) => item && typeof item === "object" && !Array.isArray(item),
		);
		const nested = body.flatMap((item) => recordArrays(item, depth + 1));
		return objects.length ? [objects, ...nested] : nested;
	}
	return Object.values(body).flatMap((value) => recordArrays(value, depth + 1));
}

/** Rows from the page's JSON: arrays where any record looks like a document. */
export function parseMellowJson(
	payloads,
	project = projectMellowJson,
	like = documentLike,
) {
	const rows = [];
	for (const { body } of payloads ?? []) {
		for (const records of recordArrays(body)) {
			if (!records.some(like)) continue;
			for (const record of records) rows.push(project(record));
		}
	}
	return rows;
}

const COLUMNS = {
	number: [
		"number",
		"no",
		"no.",
		"#",
		"document",
		"document number",
		"номер",
		"документ",
	],
	date: [
		"date",
		"document date",
		"created",
		"issued",
		"period",
		"дата",
		"период",
	],
	amount: ["amount", "sum", "total", "сумма", "итого"],
	type: ["type", "document type", "kind", "тип", "вид"],
	title: ["title", "name", "description", "название", "описание"],
	status: ["status", "state", "статус"],
};

function columnIndex(headers, aliases) {
	const names = headers.map((header) =>
		header.trim().toLowerCase().replace(/\s+/g, " "),
	);
	for (const alias of aliases) {
		const index = names.indexOf(alias);
		if (index >= 0) return index;
	}
	return -1;
}

/**
 * One table row as a document row, or null for a table that is not a document
 * list. A recognised table whose row lacks a date or a Mellow link fails loudly.
 */
export function projectMellowRow(headers, row) {
	const at = Object.fromEntries(
		Object.entries(COLUMNS).map(([field, aliases]) => [
			field,
			columnIndex(headers, aliases),
		]),
	);
	if (at.number < 0 || at.date < 0) return null;
	const cell = (field) => (at[field] < 0 ? "" : (row.cells[at[field]] ?? ""));
	const pdf_url =
		row.links.map((link) => mellowLink(link.href)).find(Boolean) ?? null;
	const date = mellowDate(cell("date"));
	if (!cell("number") || !date || !pdf_url)
		throw new CommandExecutionError(
			"A Mellow document row lacks a number, a date or a download link on my.mellow.io.",
		);
	const { amount, currency } = money(cell("amount"));
	return {
		number: cell("number"),
		date,
		type: classifyMellowType(cell("type"), cell("title"), cell("number")),
		title: cell("title"),
		amount,
		currency,
		status: cell("status"),
		pdf_url,
		source: "dom",
	};
}

/** Rows from every recognised table; other tables are ignored. */
export function parseMellowTables(tables, project = projectMellowRow) {
	const rows = [];
	for (const table of tables ?? []) {
		for (const row of table.rows) {
			if (!row.cells.some(Boolean)) continue;
			const projected = project(table.headers, row);
			if (projected === null) break;
			rows.push(projected);
		}
	}
	return rows;
}

const TASK_FIELDS = {
	id: ["id", "taskId", "number", "uuid"],
	title: ["title", "name", "subject", "description"],
	date: ["createdAt", "created", "date", "deadline", "dueDate", "finishedAt"],
};

/** One JSON task record as a row; a missing id or title fails loudly. */
export function projectMellowTask(record) {
	const id = pick(record, TASK_FIELDS.id);
	const title = pick(record, TASK_FIELDS.title);
	if (id === undefined || typeof id === "object" || typeof title !== "string")
		throw new CommandExecutionError("A Mellow task lacks an id or a title.");
	const { amount, currency } = money(
		pick(record, FIELDS.amount),
		pick(record, FIELDS.currency),
	);
	return {
		id: String(id),
		title,
		status: String(pick(record, FIELDS.status) ?? ""),
		amount,
		currency,
		date: mellowDate(String(pick(record, TASK_FIELDS.date) ?? "")) ?? "",
		source: "api",
	};
}

const taskLike = (record) =>
	record &&
	typeof record === "object" &&
	!Array.isArray(record) &&
	pick(record, TASK_FIELDS.id) !== undefined &&
	typeof pick(record, TASK_FIELDS.title) === "string";

const TASK_COLUMNS = {
	id: ["id", "#", "no", "no.", "number", "номер"],
	title: ["task", "title", "name", "задание", "задача", "название"],
	status: ["status", "state", "статус"],
	amount: ["amount", "sum", "price", "budget", "сумма", "стоимость"],
	date: ["date", "created", "deadline", "дата", "срок"],
};

/** One task table row, or null for a table that is not a task list. */
export function projectMellowTaskRow(headers, row) {
	const at = Object.fromEntries(
		Object.entries(TASK_COLUMNS).map(([field, aliases]) => [
			field,
			columnIndex(headers, aliases),
		]),
	);
	if (at.title < 0) return null;
	const cell = (field) => (at[field] < 0 ? "" : (row.cells[at[field]] ?? ""));
	if (!cell("title"))
		throw new CommandExecutionError("A Mellow task row lacks a title.");
	const { amount, currency } = money(cell("amount"));
	return {
		id: cell("id"),
		title: cell("title"),
		status: cell("status"),
		amount,
		currency,
		date: mellowDate(cell("date")) ?? "",
		source: "dom",
	};
}

function sourceArg(value) {
	const source = value ?? "auto";
	if (!SOURCES.includes(source))
		throw new ArgumentError("--source must be auto, api or dom.");
	return source;
}

async function readPage(page, url, hints) {
	await page.goto(url);
	const result = await page.evaluate(
		readMellowPage,
		MELLOW.host,
		hints,
		MELLOW.waitSeconds,
	);
	if (!result || result.auth)
		throw new AuthRequiredError(
			MELLOW.host,
			undefined,
			`Please sign in at ${MELLOW.origin}/`,
		);
	return result;
}

function choose(source, fromApi, fromDom, label) {
	const rows =
		source === "api"
			? fromApi()
			: source === "dom"
				? fromDom()
				: (() => {
						const api = fromApi();
						return api.length ? api : fromDom();
					})();
	if (!rows.length) throw new EmptyResultError(label);
	return rows;
}

/** Every document on one tab of the Mellow documents page, newest first. */
export async function listMellowDocuments(page, args = {}) {
	const tab = args.tab ?? "reports";
	if (!TAB.test(tab))
		throw new ArgumentError(
			"--tab must be a lowercase tab name such as reports.",
		);
	const source = sourceArg(args.source);
	const result = await readPage(
		page,
		MELLOW.documents(tab),
		MELLOW.hints.documents,
	);
	const rows = choose(
		source,
		() => parseMellowJson(result.api),
		() => parseMellowTables(result.tables),
		"vexy-mellow invoices",
	);
	const unique = [...new Map(rows.map((row) => [row.pdf_url, row])).values()];
	return unique.sort((a, b) => b.date.localeCompare(a.date));
}

/** Every task on the Mellow tasks page. */
export async function listMellowTasks(page, args = {}) {
	const source = sourceArg(args.source);
	const result = await readPage(page, MELLOW.tasks, MELLOW.hints.tasks);
	return choose(
		source,
		() => parseMellowJson(result.api, projectMellowTask, taskLike),
		() => parseMellowTables(result.tables, projectMellowTaskRow),
		"vexy-mellow tasks",
	);
}

/** Save one listed document, chosen by number or by its listed URL, through the session. */
export async function downloadMellowDocument(page, args) {
	const { url, number } = invoiceInput(args);
	const rows = await listMellowDocuments(page, args);
	const matches = rows.filter((row) =>
		number ? row.number === String(number) : row.pdf_url === url,
	);
	if (matches.length !== 1)
		throw new ArgumentError(
			matches.length
				? "That number matches several Mellow documents; pass the listed URL."
				: "That document is not in the Mellow documents list.",
		);
	return [await fetchPdfInPage(page, matches[0].pdf_url, args.out)];
}

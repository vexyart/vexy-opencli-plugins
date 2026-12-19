// this_file: tests/mellow.test.js
// Mellow documents and tasks through a fake page. Synthetic numbers, dates and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const {
	classifyMellowType,
	mellowDate,
	mellowLink,
	parseMellowJson,
	parseMellowTables,
	projectMellowJson,
	projectMellowRow,
	readMellowPage,
} = await import("../lib/mellow.js");
await import("../vexy-mellow.js");
const list = definitions.get("vexy-mellow/invoices");
const tasks = definitions.get("vexy-mellow/tasks");
const pdf = definitions.get("vexy-mellow/invoice-pdf");

const fakePage = (result) => {
	const visits = [];
	return {
		visits,
		async goto(url) {
			visits.push(url);
		},
		async evaluate() {
			return result;
		},
	};
};
const apiBody = {
	data: {
		total: 2,
		items: [
			{
				id: 11,
				document_number: "DEMO-1",
				document_type: "Invoice",
				created_at: "2099-01-31T10:00:00Z",
				amount: { value: 100, currency: "usd" },
				status: "paid",
				download_url: "/documents/11/download",
			},
			{
				id: 12,
				documentNumber: "DEMO-2",
				title: "Acceptance certificate",
				documentDate: "28.02.2099",
				sum: "200.00 EUR",
				fileUrl: "https://my.mellow.io/documents/12/download",
			},
		],
		currencies: [{ code: "USD" }],
	},
};
const table = {
	headers: ["Document", "Type", "Period", "Amount", "Status", ""],
	rows: [
		{
			cells: [
				"DEMO-3",
				"Report",
				"01.03.2099 – 31.03.2099",
				"1 000,00 USD",
				"Signed",
				"Download",
			],
			links: [
				{ href: "https://my.mellow.io/documents/13/pdf", text: "Download" },
			],
		},
	],
};

test("JSON records become typed rows with absolute Mellow links, newest first", async () => {
	const page = fakePage({
		api: [{ path: "/api/documents", body: apiBody }],
		tables: [table],
	});
	expect(await list.func(page, {})).toEqual([
		{
			number: "DEMO-2",
			date: "2099-02-28",
			type: "certificate",
			title: "Acceptance certificate",
			amount: 200,
			currency: "EUR",
			status: "",
			pdf_url: "https://my.mellow.io/documents/12/download",
			source: "api",
		},
		{
			number: "DEMO-1",
			date: "2099-01-31",
			type: "invoice",
			title: "",
			amount: 100,
			currency: "USD",
			status: "paid",
			pdf_url: "https://my.mellow.io/documents/11/download",
			source: "api",
		},
	]);
	expect(page.visits).toEqual([
		"https://my.mellow.io/documents/?lang=en#reports",
	]);
});

test("without page JSON the table is read; --source dom forces it, --source api refuses it", async () => {
	const expected = [
		{
			number: "DEMO-3",
			date: "2099-03-31",
			type: "report",
			title: "",
			amount: 1000,
			currency: "USD",
			status: "Signed",
			pdf_url: "https://my.mellow.io/documents/13/pdf",
			source: "dom",
		},
	];
	expect(await list.func(fakePage({ api: [], tables: [table] }), {})).toEqual(
		expected,
	);
	expect(
		await list.func(
			fakePage({ api: [{ path: "/x", body: apiBody }], tables: [table] }),
			{ source: "dom" },
		),
	).toEqual(expected);
	await expect(
		list.func(fakePage({ api: [], tables: [table] }), { source: "api" }),
	).rejects.toMatchObject({ code: "EMPTY_RESULT" });
});

test("other tabs, bad arguments, sign-in and malformed records fail with typed errors", async () => {
	const page = fakePage({ api: [], tables: [table] });
	await list.func(page, { tab: "invoices" });
	expect(page.visits).toEqual([
		"https://my.mellow.io/documents/?lang=en#invoices",
	]);
	await expect(list.func(page, { tab: "x#y" })).rejects.toMatchObject({
		code: "ARGUMENT",
	});
	await expect(list.func(page, { source: "all" })).rejects.toMatchObject({
		code: "ARGUMENT",
	});
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
		hint: "Please sign in at https://my.mellow.io/",
	});
	await expect(
		list.func(fakePage({ api: [], tables: [] }), {}),
	).rejects.toMatchObject({
		code: "EMPTY_RESULT",
	});
	const good = apiBody.data.items[0];
	expect(() => projectMellowJson({ ...good, created_at: "soon" })).toThrow(
		"lacks",
	);
	expect(() =>
		projectMellowJson({ ...good, download_url: "https://evil.example/a.pdf" }),
	).toThrow("lacks");
	expect(() =>
		projectMellowRow(table.headers, { ...table.rows[0], links: [] }),
	).toThrow("lacks");
});

test("unrelated JSON arrays and tables are ignored", () => {
	expect(
		parseMellowJson([{ body: { currencies: [{ code: "USD" }], n: [1, 2] } }]),
	).toEqual([]);
	// Menus have links but no dates; transactions have dates but no links.
	expect(
		parseMellowJson([
			{
				body: {
					menu: [{ title: "Documents", url: "/documents/" }],
					transactions: [{ title: "Payout", date: "2099-01-01", amount: 5 }],
				},
			},
		]),
	).toEqual([]);
	expect(
		parseMellowTables([
			{ headers: ["Name", "Email"], rows: [{ cells: ["a", "b"], links: [] }] },
		]),
	).toEqual([]);
});

test("helpers classify types, read periods and keep links on my.mellow.io", () => {
	expect(classifyMellowType("Счёт")).toBe("invoice");
	expect(classifyMellowType("Акт выполненных работ")).toBe("certificate");
	expect(classifyMellowType("Monthly report")).toBe("report");
	expect(classifyMellowType("Other")).toBe("document");
	expect(mellowDate("01.01.2099 - 31.01.2099")).toBe("2099-01-31");
	expect(mellowDate("Jan 5, 2099")).toBe("2099-01-05");
	expect(mellowDate("later")).toBeNull();
	expect(mellowLink("/a/b")).toBe("https://my.mellow.io/a/b");
	expect(mellowLink({ url: "/c" })).toBe("https://my.mellow.io/c");
	expect(mellowLink("http://my.mellow.io/a")).toBeNull();
	expect(mellowLink("https://mellow.io.evil.example/a")).toBeNull();
	const withCredentials = new URL("https://my.mellow.io/a");
	withCredentials.username = "user";
	withCredentials.password = "pw";
	expect(mellowLink(withCredentials.href)).toBeNull();
});

test("tasks come from JSON or a task table", async () => {
	const api = [
		{
			path: "/api/tasks",
			body: {
				results: [
					{
						id: 7,
						title: "DEMO task",
						status: "done",
						price: 50,
						currency: "USD",
						deadline: "2099-04-01",
					},
				],
			},
		},
	];
	const page = fakePage({ api, tables: [] });
	expect(await tasks.func(page, {})).toEqual([
		{
			id: "7",
			title: "DEMO task",
			status: "done",
			amount: 50,
			currency: "USD",
			date: "2099-04-01",
			source: "api",
		},
	]);
	expect(page.visits).toEqual(["https://my.mellow.io/ftasks?lang=en"]);
	const taskTable = {
		headers: ["#", "Task", "Status", "Budget", "Deadline"],
		rows: [
			{ cells: ["8", "TEST task", "open", "$75.00", "05.04.2099"], links: [] },
		],
	};
	expect(
		await tasks.func(fakePage({ api: [], tables: [taskTable] }), {}),
	).toEqual([
		{
			id: "8",
			title: "TEST task",
			status: "open",
			amount: 75,
			currency: "USD",
			date: "2099-04-05",
			source: "dom",
		},
	]);
});

test("invoice-pdf refuses unlisted or ambiguous documents; every command is a read", async () => {
	const page = fakePage({ api: [{ path: "/x", body: apiBody }], tables: [] });
	await expect(
		pdf.func(page, { number: "DEMO-9", out: "/tmp/never.pdf" }),
	).rejects.toThrow("not in the Mellow documents list");
	await expect(
		pdf.func(page, {
			url: "https://my.mellow.io/documents/99/download",
			out: "/tmp/never.pdf",
		}),
	).rejects.toThrow("not in the Mellow documents list");
	await expect(pdf.func(page, { out: "/tmp/never.pdf" })).rejects.toMatchObject(
		{ code: "ARGUMENT" },
	);
	const twice = {
		body: {
			items: [
				apiBody.data.items[0],
				{ ...apiBody.data.items[0], download_url: "/documents/99/download" },
			],
		},
	};
	await expect(
		pdf.func(fakePage({ api: [twice], tables: [] }), {
			number: "DEMO-1",
			out: "/tmp/never.pdf",
		}),
	).rejects.toThrow("several");
	for (const command of [list, tasks, pdf]) {
		expect(command.access).toBe("read");
		expect(command.example).toContain("--profile <profile>");
	}
});

// A tiny DOM: elements answer the handful of selectors the browser callback uses.
const element = (tag, attrs = {}, children = [], text = "") => {
	const node = {
		tag,
		attrs,
		children,
		get textContent() {
			return text + children.map((child) => child.textContent).join(" ");
		},
		get href() {
			return attrs.href;
		},
		matches(selector) {
			return selector.split(",").some((part) => {
				const role = /^\[role="([\w-]+)"\]$/.exec(part.trim());
				if (role) return attrs.role === role[1];
				if (part.trim() === "a[href]")
					return tag === "a" && Boolean(attrs.href);
				if (part.trim() === 'input[type="password"]')
					return tag === "input" && attrs.type === "password";
				return tag === part.trim();
			});
		},
		querySelectorAll(selector) {
			const found = [];
			const walk = (parent) => {
				for (const child of parent.children) {
					if (child.matches(selector)) found.push(child);
					walk(child);
				}
			};
			walk(node);
			return found;
		},
		querySelector(selector) {
			return node.querySelectorAll(selector)[0] ?? null;
		},
	};
	return node;
};

test("the browser callback is closure-free, re-reads only safe same-origin JSON and reads tables", async () => {
	// Rebuild from source as OpenCLI does: any module capture would throw here.
	const callback = new Function(`return ${readMellowPage.toString()}`)();
	const row = (cells, link) =>
		element("tr", {}, [
			...cells.map((cell) => element("td", {}, [], cell)),
			...(link
				? [element("td", {}, [element("a", { href: link }, [], "PDF")])]
				: []),
		]);
	const body = element("body", {}, [
		element("table", {}, [
			element(
				"tr",
				{},
				["Document", "Date", ""].map((h) => element("th", {}, [], h)),
			),
			row(["DEMO-4", "2099-05-01"], "https://my.mellow.io/documents/14/pdf"),
		]),
	]);
	const requested = [];
	const saved = {
		performance: globalThis.performance,
		fetch: globalThis.fetch,
	};
	Object.assign(globalThis, {
		location: {
			host: "my.mellow.io",
			origin: "https://my.mellow.io",
			pathname: "/documents/",
		},
		document: body,
		performance: {
			getEntriesByType: () =>
				[
					"https://my.mellow.io/api/documents?page=1",
					"https://my.mellow.io/api/documents/5/cancel",
					"https://my.mellow.io/api/payment/documents",
					"https://other.example/api/documents",
					"https://my.mellow.io/api/profile",
				].map((name) => ({ name, initiatorType: "fetch" })),
		},
		fetch: async (url, init) => {
			requested.push([url, init.method]);
			return {
				ok: true,
				status: 200,
				headers: { get: () => "application/json" },
				json: async () => ({ items: [] }),
			};
		},
	});
	try {
		const result = await callback("my.mellow.io", ["document"], 0);
		expect(requested).toEqual([
			["https://my.mellow.io/api/documents?page=1", "GET"],
		]);
		expect(result.api).toEqual([
			{ path: "/api/documents", body: { items: [] } },
		]);
		expect(result.tables).toEqual([
			{
				headers: ["Document", "Date", ""],
				rows: [
					{
						cells: ["DEMO-4", "2099-05-01", "PDF"],
						links: [
							{ href: "https://my.mellow.io/documents/14/pdf", text: "PDF" },
						],
					},
				],
			},
		]);
		globalThis.document = element("body", {}, [
			element("input", { type: "password" }),
		]);
		expect(await callback("my.mellow.io", ["document"], 0)).toEqual({
			auth: true,
		});
		globalThis.location = {
			host: "evil.example",
			origin: "https://evil.example",
			pathname: "/",
		};
		expect(await callback("my.mellow.io", ["document"], 0)).toEqual({
			auth: true,
		});
	} finally {
		delete globalThis.location;
		delete globalThis.document;
		Object.assign(globalThis, saved);
	}
});

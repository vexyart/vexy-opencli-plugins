// this_file: tests/saldeo-read.test.js
import { expect, test } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { definitions } from "./opencli-fixture.js";

const { parseAutomationConfig } = await import("../saldeo/read-automation.js");
const { readContractors } = await import("../saldeo/read-contractors.js");
const {
	projectDocument,
	readDocuments,
	readListing: listingCallback,
} = await import("../saldeo/read-documents.js");
const { AUTOMATION, CONTRACTORS, LOGIN, SALDEO, SEARCH } = await import(
	"../saldeo/selectors.js"
);
await import("../vexy-saldeo.js");

const contractorPath = new URL(SALDEO.contractorsUrl).pathname;

function makeContractorPage(pages) {
	let number = 1;
	let pageSize = 100;
	let loadingOptions = false;
	const detail = [];
	const location = new URL(SALDEO.contractorsUrl);
	const pager = {
		value: 1,
		getAttribute: () => String(pages.length),
		focus() {},
		dispatchEvent(event) {
			if (event.type === "keydown") number = Number(this.value);
		},
	};
	const pageSizeControl = {
		get textContent() {
			return String(pageSize);
		},
		click() {
			loadingOptions = true;
		},
	};
	const table = {
		querySelectorAll(selector) {
			if (selector === CONTRACTORS.headers) {
				return Object.values(CONTRACTORS.columns).map((value) => ({
					getAttribute: () => value,
				}));
			}
			if (selector !== CONTRACTORS.rows) return [];
			return pages[number - 1].map((row) => ({
				querySelectorAll: () =>
					Object.keys(CONTRACTORS.columns).map((key) => ({
						textContent: row[key] || "",
					})),
				querySelector: () => ({
					getAttribute: () =>
						row.direct ? `${SALDEO.contractorDetailsPath}?id=${row.id}` : null,
					click: () => {
						location.href = `${SALDEO.origin}${SALDEO.contractorDetailsPath}?id=${row.id}`;
						detail.push(row.id);
					},
				}),
			}));
		},
	};
	const document = {
		querySelector(selector) {
			if (selector === CONTRACTORS.table) return table;
			if (selector === CONTRACTORS.pageSize) return pageSizeControl;
			if (selector === CONTRACTORS.pageInput) return pager;
			if (
				selector === CONTRACTORS.country[0] &&
				location.pathname !== contractorPath
			) {
				const row = pages
					.flat()
					.find(({ id }) => id === location.searchParams.get("id"));
				return { textContent: row?.detailCountry ?? "" };
			}
			return null;
		},
		querySelectorAll(selector) {
			if (selector !== CONTRACTORS.options || !loadingOptions) return [];
			return [
				{
					textContent: "300",
					click() {
						pageSize = 300;
						loadingOptions = false;
					},
				},
			];
		},
	};
	const context = createContext({
		URLSearchParams,
		Event,
		KeyboardEvent: Event,
		location,
		document,
	});
	return {
		detail,
		get pageSize() {
			return pageSize;
		},
		goto(value) {
			location.href = value;
			if (location.pathname === contractorPath) {
				number = 1;
				pager.value = 1;
				pageSize = 100;
			}
		},
		evaluate(fn, ...args) {
			return runInContext(`(${fn.toString()})`, context)(...args);
		},
	};
}

test("reads every contractor page at 300 and resolves routes and country from the legacy details link", async () => {
	const page = makeContractorPage([
		[
			{
				id: "1",
				name: "Synthetic partner A",
				short_name: "example-a",
				detailCountry: "Polska",
			},
		],
		[
			{
				id: "2",
				name: "Synthetic partner B",
				short_name: "example-b",
				country: "France",
				direct: true,
			},
		],
	]);
	const result = await readContractors(page);
	expect(result.map(({ saldeo_id, country }) => [saldeo_id, country])).toEqual([
		["1", "Polska"],
		["2", "France"],
	]);
	expect(page.pageSize).toBe(300);
	expect(page.detail).toEqual(["1"]);
	expect(result[0].detail_url).toBe(
		`${SALDEO.origin}${SALDEO.contractorDetailsPath}?id=1`,
	);
});

test("exposes full contractor row schema and no internal route field", async () => {
	const page = makeContractorPage([
		[
			{
				id: "2",
				name: "Synthetic partner",
				short_name: "example",
				country: "France",
				direct: true,
			},
		],
	]);
	const command = definitions.get("vexy-saldeo/contractors");
	const [record] = await command.func(page);
	expect(Object.keys(record).sort()).toEqual([...command.columns].sort());
	expect(record.short_name).toBe("example");
});

test("contractor listing opt-out traverses pages without opening missing details", async () => {
	const page = makeContractorPage([
		[
			{
				id: "1",
				name: "Synthetic partner A",
				short_name: "example-a",
				detailCountry: "Polska",
			},
		],
		[
			{
				id: "2",
				name: "Synthetic partner B",
				short_name: "example-b",
				country: "France",
				direct: true,
			},
		],
	]);
	const command = definitions.get("vexy-saldeo/contractors");
	const flag = command.args.find((arg) => arg.name === "resolve-details");
	expect(flag).toMatchObject({ type: "boolean", default: true });
	const result = await command.func(page, { "resolve-details": false });
	expect(
		result.map(({ name, saldeo_id, country }) => [name, saldeo_id, country]),
	).toEqual([
		["Synthetic partner A", "", ""],
		["Synthetic partner B", "2", "France"],
	]);
	expect(page.pageSize).toBe(300);
	expect(page.detail).toEqual([]);
});

test("normalizes a document date and accounting period from Polish listing values", () => {
	expect(
		projectDocument(
			{
				doc_id: "8",
				number: "Example/1",
				date: "29.02.2024",
				period: "03/2024",
				type: "FK",
				contractor: null,
				file_name: "",
			},
			{ contractor: "Synthetic contractor", file_name: "fixture.pdf" },
		),
	).toEqual({
		doc_id: "8",
		number: "Example/1",
		date: "2024-02-29",
		period: "2024-03",
		type: "FK",
		contractor: "Synthetic contractor",
		file_name: "fixture.pdf",
	});
	expect(
		projectDocument({ doc_id: "9", date: "29.02.2025", period: "13/2025" }),
	).toMatchObject({
		date: "",
		period: "",
		contractor: "",
		file_name: "",
	});
});

test("collects every document page before resolving known missing supplier fields", async () => {
	let pageNumber = 0;
	let route = new URL(SALDEO.documentSearchUrl);
	const opened = [];
	const listing = [
		{
			range: "1–2 z 3",
			next: true,
			rows: [
				{
					doc_id: "1",
					file_name: "fixture-a.pdf",
					contractor: "Synthetic supplier",
				},
				{ doc_id: "2", file_name: "fixture-b.pdf", contractor: "" },
			],
		},
		{
			range: "3–3 z 3",
			next: false,
			rows: [
				{
					doc_id: "3",
					contractor: null,
					href: `${SALDEO.origin}${SALDEO.documentDetailsPath}?id=3`,
				},
			],
		},
	];
	const page = {
		goto(value) {
			route = new URL(value);
			opened.push(route.searchParams.get("id"));
		},
		evaluate(fn) {
			if (fn.name === "readState")
				return { origin: route.origin, path: route.pathname, login: false };
			if (fn.name === "advanceListing") return Boolean(++pageNumber);
			if (fn.name === "readListing") return listing[pageNumber];
			if (fn.name === "readEditor")
				return { contractor: "Existing supplier", file_name: "fixture-c.pdf" };
			throw new Error("Unexpected browser callback");
		},
	};
	const result = await readDocuments(page, true);
	expect(result.map(({ doc_id }) => doc_id)).toEqual(["2"]);
	expect(opened).toEqual(["3"]);
	expect(pageNumber).toBe(1);
});

test("rejects repeated document pages as an incomplete scan", async () => {
	const route = new URL(SALDEO.documentSearchUrl);
	let pageNumber = 0;
	const page = {
		evaluate(fn) {
			if (fn.name === "readState")
				return { origin: route.origin, path: route.pathname, login: false };
			if (fn.name === "advanceListing") return Boolean(++pageNumber);
			if (fn.name === "readListing") {
				return {
					next: pageNumber === 0,
					rows: pageNumber
						? [{ doc_id: "1" }, { doc_id: "3" }]
						: [{ doc_id: "1" }],
				};
			}
			throw new Error("Unexpected browser callback");
		},
	};
	await expect(readDocuments(page)).rejects.toMatchObject({
		code: "COMMAND_EXEC",
	});
});

test("automation parser scopes mailbox extraction to the supplied whitelist text", () => {
	const intake = ["fixture", "dok.saldeo.pl"].join("@");
	const code = ["a", "b", "1", "2"].join("");
	const input = `Automatyzacja\n${intake} (${code})\nOwner: unrelated@example.com`;
	expect(
		parseAutomationConfig(
			input,
			AUTOMATION,
			"b@example.com A@example.com b@example.com",
		),
	).toEqual({
		document_address: intake,
		whitelist: ["A@example.com", "b@example.com"],
		pin: code,
	});
	expect(parseAutomationConfig("No configured mailbox", AUTOMATION)).toBeNull();
	expect(
		parseAutomationConfig(
			`${intake}\nPINCODES do not match a standalone PIN label`,
			AUTOMATION,
			"",
		)?.pin,
	).toBe("");
});

function makeAutomationPage(input, sections) {
	const document = { querySelector: () => input };
	const location = new URL(SALDEO.automationUrl);
	const context = createContext({ URLSearchParams, location, document });
	input.querySelectorAll = (selector) => sections[selector] ?? [];
	return {
		evaluate(fn, ...args) {
			if (fn.name === "readState")
				return {
					origin: location.origin,
					path: location.pathname,
					login: false,
				};
			return runInContext(`(${fn.toString()})`, context)(...args);
		},
	};
}

test("automation browser read ignores mailbox values outside the whitelist element", async () => {
	const intake = ["fixture", "dok.saldeo.pl"].join("@");
	const command = definitions.get("vexy-saldeo/automation-config");
	for (const [site, expected] of [
		["allowed@example.com", ["allowed@example.com"]],
		["", []],
	]) {
		const page = makeAutomationPage(
			{
				innerText: `Automatyzacja\n${intake}\nOwner: unrelated@example.com\n${site}`,
			},
			{ [AUTOMATION.whitelistElements]: [{ tagName: "DIV", innerText: site }] },
		);
		const [result] = await command.func(page);
		expect(result.whitelist).toEqual(expected);
	}
});

test("automation browser read finds the explicitly labelled whitelist list only", async () => {
	const intake = ["fixture", "dok.saldeo.pl"].join("@");
	const page = makeAutomationPage(
		{ innerText: `${intake}\nOwner: unrelated@example.com` },
		{
			[AUTOMATION.whitelistHeadings]: [
				{
					tagName: "H3",
					textContent: " Biała lista nadawców: ",
					nextElementSibling: {
						matches: (selector) => selector === AUTOMATION.whitelistList,
						innerText: "allowed@example.com",
					},
				},
			],
		},
	);
	const command = definitions.get("vexy-saldeo/automation-config");
	expect(await command.func(page)).toEqual([
		{ document_address: intake, whitelist: ["allowed@example.com"], pin: "" },
	]);
});

test("automation browser read rejects missing and ambiguous whitelist elements without disclosing any text", async () => {
	const intake = ["fixture", "dok.saldeo.pl"].join("@");
	const code = ["r", "e", "9", "9"].join("");
	const text = `Automatyzacja\n${intake} (${code})\nPrivate field: unrelated@example.com`;
	const panel = { tagName: "DIV", innerText: "allowed@example.com" };
	const command = definitions.get("vexy-saldeo/automation-config");
	const cases = [
		{},
		{ [AUTOMATION.whitelistElements]: [panel, { ...panel }] },
		{
			[AUTOMATION.whitelistHeadings]: [
				{
					tagName: "LEGEND",
					textContent: "Biała lista",
					parentElement: { tagName: "BODY", innerText: text },
				},
			],
		},
	];
	for (const sections of cases) {
		const page = makeAutomationPage({ innerText: text }, sections);
		try {
			await command.func(page);
			throw new Error("Expected an unidentified whitelist to fail");
		} catch (error) {
			expect(error).toMatchObject({ code: "COMMAND_EXEC" });
			expect(error.message).toMatch(/whitelist element/);
			expect(error.message).not.toContain(intake);
			expect(error.message).not.toContain(code);
			expect(error.message).not.toContain("unrelated@example.com");
		}
	}
});

test("detects the Saldeo login form on every read command before reading private data", async () => {
	const page = {
		evaluate(fn, selector) {
			expect(fn.name).toBe("readState");
			expect(selector).toBe(LOGIN.password);
			return { origin: SALDEO.origin, path: "/login", login: true };
		},
	};
	for (const name of ["contractors", "documents", "automation-config"]) {
		const command = definitions.get(`vexy-saldeo/${name}`);
		expect(command).toMatchObject({
			access: "read",
			strategy: "cookie",
			defaultWindowMode: "foreground",
		});
		try {
			await command.func(page, {});
			throw new Error("Expected authentication failure");
		} catch (error) {
			expect(error).toMatchObject({ code: "AUTH_REQUIRED" });
		}
	}
});

test("rewinds a restored document list before scanning forward", async () => {
	let index = 1;
	const route = new URL(SALDEO.documentSearchUrl);
	const page = {
		evaluate(fn, ...args) {
			if (fn.name === "readState")
				return { origin: route.origin, path: route.pathname, login: false };
			if (fn.name === "advanceListing") {
				index += args[3] === SEARCH.previous ? -1 : 1;
				return true;
			}
			if (fn.name === "readListing") {
				return {
					range: `${index + 1}–${index + 1} z 2`,
					previous: index > 0,
					next: index < 1,
					rows: [
						{
							doc_id: String(index + 1),
							file_name: "fixture.pdf",
							contractor: "",
						},
					],
				};
			}
			throw new Error("Unexpected browser callback");
		},
	};
	expect((await readDocuments(page)).map(({ doc_id }) => doc_id)).toEqual([
		"1",
		"2",
	]);
});

test("the archive scan must match the search page total, and reads hyphenated Polish dates", async () => {
	const route = new URL(SALDEO.documentSearchUrl);
	const page = {
		evaluate(fn) {
			if (fn.name === "readState")
				return { origin: route.origin, path: route.pathname, login: false };
			if (fn.name === "readListing")
				return {
					range: "1–2 z 3",
					next: false,
					previous: false,
					rows: [
						{ doc_id: "1", contractor: "A", file_name: "a.pdf" },
						{ doc_id: "2", contractor: "B", file_name: "b.pdf" },
					],
				};
			throw new Error("Unexpected browser callback");
		},
	};
	await expect(readDocuments(page)).rejects.toThrow(
		"reported 3 documents but listed 2",
	);
	let range = "1–2 z 0\u00a0002";
	const separated = {
		evaluate(fn) {
			if (fn.name === "readState")
				return { origin: route.origin, path: route.pathname, login: false };
			return {
				range,
				next: false,
				previous: false,
				rows: [
					{ doc_id: "1", contractor: "A", file_name: "a.pdf" },
					{ doc_id: "2", contractor: "B", file_name: "b.pdf" },
				],
			};
		},
	};
	expect(await readDocuments(separated)).toHaveLength(2);
	range = "";
	await expect(readDocuments(separated)).rejects.toThrow(
		"total could not be read",
	);
	expect(
		projectDocument({ doc_id: "4", date: "05-01-2099", period: "01/2099" }),
	).toMatchObject({ date: "2099-01-05", period: "2099-01" });
});

test("the archive row reader takes type, number, file, contractor, dates and month from qa-id cells", () => {
	const cell = (text) => ({ textContent: text });
	const row = {
		querySelector(selector) {
			const cells = {
				[SEARCH.fileLink]: {
					textContent: " fixture.pdf ",
					getAttribute: () =>
						"/firma/dokumenty/detale-dokumentu.hta?id=77&section=DOCUMENT_DETAILS",
				},
				[SEARCH.type]: cell("FK"),
				[SEARCH.number]: cell("FV/1"),
				[SEARCH.contractor]: cell(" Synthetic "),
				[SEARCH.issued]: cell("05-01-2099"),
				[SEARCH.added]: cell("06-01-2099do 01/2099"),
			};
			return cells[selector] ?? null;
		},
	};
	const next = {
		tagName: "BUTTON",
		disabled: false,
		className: "ds-icon-btn",
		textContent: " chevron_right ",
	};
	const previous = {
		tagName: "DIV",
		disabled: false,
		className: "ds-icon-btn ds-icon-btn--disabled",
		textContent: " chevron_left ",
	};
	const context = createContext({
		URL,
		location: new URL(SALDEO.documentSearchUrl),
		document: {
			querySelector: (selector) =>
				selector === SEARCH.range ? { textContent: " 1–1 z 1 " } : null,
			querySelectorAll: (selector) =>
				selector === SEARCH.rows
					? [row]
					: selector === SEARCH.pageButtons
						? [previous, next]
						: [],
		},
	});
	const readListing = runInContext(`(${listingCallback.toString()})`, context);
	expect(
		readListing(
			SALDEO.origin,
			new URL(SALDEO.documentSearchUrl).pathname,
			SALDEO.documentDetailsPath,
			SEARCH,
		),
	).toEqual({
		range: "1–1 z 1",
		next: true,
		previous: false,
		rows: [
			{
				doc_id: "77",
				href: `${SALDEO.origin}/firma/dokumenty/detale-dokumentu.hta?id=77&section=DOCUMENT_DETAILS`,
				number: "FV/1",
				date: "05-01-2099",
				period: "01/2099",
				type: "FK",
				contractor: "Synthetic",
				file_name: "fixture.pdf",
			},
		],
	});
});

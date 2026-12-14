// this_file: tests/ionos-billing.test.js
// IONOS invoice list through a fake page. Synthetic numbers, dates and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectIonos } = await import("../lib/ionos-billing.js");
await import("../vexy-ionos.js");
const list = definitions.get("vexy-ionos/invoices");
const HEADERS = ["DATE", "TOTAL", "SERVICE", "INVOICE NUMBER", "ACTION"];
const START = "https://my.ionos.com/account/billing/invoices";

const row = (n, date, amount) => ({
	cells: [
		date,
		`${amount} Invoice`,
		"Example Server",
		`9 9 9 ${n}`,
		"Download invoice",
	],
	parts: [
		[date],
		[amount, "Invoice"],
		["Example Server"],
		["9 9 9", n],
		["Download invoice"],
	],
	href: `https://my.ionos.com/account/billing/invoices/download?ref=ref${n}`,
});

function fakePage(pages, { host = "my.ionos.com", login = false } = {}) {
	let current = 0;
	const visited = [];
	return {
		visited,
		async goto(url) {
			visited.push(url);
			const p = new URL(url).searchParams.get("page");
			current = p ? Number(p) : 0;
		},
		async evaluate() {
			return {
				host,
				path: "/account/billing/invoices",
				login,
				headers: HEADERS,
				rows: pages[current] ?? [],
				next:
					current + 1 < pages.length
						? `${START}?page=${current + 1}&size=20`
						: "",
			};
		},
	};
}

test("all pages are read with ISO dates, amounts, numbers and download links", async () => {
	const page = fakePage([
		[row("100000000001", "12/08/2099", "$10.50")],
		[row("100000000002", "1/8/2099", "$20.00")],
	]);
	const rows = await list.func(page, {});
	expect(rows).toEqual([
		{
			number: "100000000001",
			date: "2099-12-08",
			amount: 10.5,
			currency: "USD",
			status: "Invoice",
			service: "Example Server",
			pdf_url:
				"https://my.ionos.com/account/billing/invoices/download?ref=ref100000000001",
		},
		{
			number: "100000000002",
			date: "2099-01-08",
			amount: 20,
			currency: "USD",
			status: "Invoice",
			service: "Example Server",
			pdf_url:
				"https://my.ionos.com/account/billing/invoices/download?ref=ref100000000002",
		},
	]);
	expect(page.visited).toEqual([START, `${START}?page=1&size=20`]);
});

test("a sign-in page raises auth-required naming the invoice page", async () => {
	await expect(
		list.func(fakePage([[]], { host: "login.ionos.com" }), {}),
	).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
		hint: `Please sign in at ${START}`,
	});
	await expect(
		list.func(fakePage([[]], { login: true }), {}),
	).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
});

test("an empty list, a changed table or a foreign download link fails", async () => {
	await expect(list.func(fakePage([[]]), {})).rejects.toMatchObject({
		code: "EMPTY_RESULT",
	});
	expect(() => projectIonos({ headers: ["DATE"], rows: [] })).toThrow(
		"changed its columns",
	);
	const foreign = {
		...row("1", "12/08/2099", "$1.00"),
		href: "https://example.com/account/billing/invoices/download?ref=x",
	};
	expect(() => projectIonos({ headers: HEADERS, rows: [foreign] })).toThrow(
		"lacks a date",
	);
});

test("a repeating next-page link is refused", async () => {
	const page = fakePage([
		[row("1", "12/08/2099", "$1.00")],
		[row("1", "12/08/2099", "$1.00")],
	]);
	await expect(list.func(page, {})).rejects.toThrow("repeated a page");
});

test("both IONOS commands are read-only", () => {
	for (const name of ["invoices", "invoice-pdf"])
		expect(definitions.get(`vexy-ionos/${name}`).access).toBe("read");
});

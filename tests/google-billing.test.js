// this_file: tests/google-billing.test.js
// Google Cloud billing documents read through a fake page. Synthetic accounts and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectTable } = await import("../lib/google-billing.js");
await import("../vexy-google.js");
const list = definitions.get("vexy-google/invoices");

const HEADERS = ["", "Issue date", "Document type", "Amount", "Edit"];
const ACCOUNT = "AAAAAA-BBBBBB-CCCCCC";
const row = (date, amount) => ["", date, "Statement", `PLN ${amount}`, ""];

function fakePage({
	host = "console.cloud.google.com",
	accounts = [ACCOUNT],
	pages,
	total,
}) {
	let current = 0;
	const visited = [];
	return {
		visited,
		async goto(url) {
			visited.push(url);
		},
		async evaluate() {
			return { host, path: "/billing", accounts };
		},
		async frames() {
			return [
				{
					index: 0,
					url: "https://payments.google.com/payments/u/0/documentcenter",
					name: "x",
					frameId: "f",
				},
			];
		},
		async evaluateInFrame(js) {
			if (js.includes("next.click()")) {
				if (current + 1 >= pages.length) return false;
				current += 1;
				return true;
			}
			return JSON.stringify({
				path: "/payments/u/0/documentcenter",
				headers: HEADERS,
				rows: pages[current],
				next: current + 1 < pages.length,
				total: total ?? pages.flat().length,
			});
		},
	};
}

test("every page of every billing account is read with ISO dates and amounts", async () => {
	const page = fakePage({
		pages: [
			[row("November 30, 2099", "1.82"), row("October 31, 2099", "4.34")],
			[row("September 30, 2099", "5.63")],
		],
	});
	const rows = await list.func(page, {});
	expect(rows).toEqual([
		{
			billing_account: ACCOUNT,
			number_missing: true,
			date: "2099-11-30",
			type: "Statement",
			amount: 1.82,
			currency: "PLN",
		},
		{
			billing_account: ACCOUNT,
			number_missing: true,
			date: "2099-10-31",
			type: "Statement",
			amount: 4.34,
			currency: "PLN",
		},
		{
			billing_account: ACCOUNT,
			number_missing: true,
			date: "2099-09-30",
			type: "Statement",
			amount: 5.63,
			currency: "PLN",
		},
	]);
	expect(page.visited).toEqual([
		"https://console.cloud.google.com/billing",
		`https://console.cloud.google.com/billing/${ACCOUNT}/invoices`,
	]);
}, 20000);

test("a total that differs from the rows read fails instead of returning a partial list", async () => {
	const page = fakePage({
		pages: [[row("November 30, 2099", "1.82")]],
		total: 5,
	});
	await expect(list.func(page, {})).rejects.toThrow(
		"shows 5 documents; 1 were read",
	);
});

test("a sign-in redirect raises auth-required", async () => {
	const page = fakePage({ host: "accounts.google.com", pages: [[]] });
	await expect(list.func(page, {})).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
	});
});

test("no billing account is an empty result", async () => {
	const page = fakePage({ accounts: [], pages: [[]] });
	await expect(list.func(page, {})).rejects.toMatchObject({
		code: "EMPTY_RESULT",
	});
}, 40000);

test("a table without the expected columns or with a misaligned row is refused", () => {
	expect(() =>
		projectTable({ headers: ["", "Date", "Amount"], rows: [] }, ACCOUNT),
	).toThrow("changed its columns");
	expect(() =>
		projectTable(
			{ headers: HEADERS, rows: [["", "November 30, 2099"]] },
			ACCOUNT,
		),
	).toThrow("does not match");
	expect(() =>
		projectTable(
			{ headers: HEADERS, rows: [["", "soon", "Statement", "PLN 1.00", ""]] },
			ACCOUNT,
		),
	).toThrow("lacks a readable");
});

test("the Google command is read-only and navigates itself", () => {
	expect(list.access).toBe("read");
	expect(list.navigateBefore).toBe(false);
});

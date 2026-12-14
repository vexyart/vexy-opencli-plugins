// this_file: tests/elevenlabs-billing.test.js
// ElevenLabs invoice table and credit counter through a fake page. Synthetic data only.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { elevenLabsDate, parseCredits, projectElevenLabs } = await import(
	"../lib/elevenlabs-billing.js"
);
await import("../vexy-elevenlabs.js");
const list = definitions.get("vexy-elevenlabs/invoices");
const credits = definitions.get("vexy-elevenlabs/credits");
const pdf = definitions.get("vexy-elevenlabs/invoice-pdf");
const HEADERS = ["INVOICE ID", "CREATION DATE", "STATUS", "AMOUNT"];
const stripe = (n) =>
	`https://invoice.stripe.com/i/acct_example/test_token${n}?s=ap`;
const row = (n, date, amount) => ({
	cells: [`in_example${n}`, date, "Paid", amount],
	links: [stripe(n)],
});
const state = (rows, extra = {}) => ({
	host: "elevenlabs.io",
	path: "/app/subscription/invoices",
	login: false,
	headers: HEADERS,
	rows,
	year: 2098,
	today: "2098-12-31",
	...extra,
});

function fakePage(states) {
	const visited = [];
	let reads = 0;
	return {
		visited,
		async goto(url) {
			visited.push(url);
		},
		async evaluate() {
			const next = states[Math.min(reads, states.length - 1)];
			reads += 1;
			return next;
		},
		async wait() {},
	};
}

test("rows map to ISO dates, amounts and Stripe PDF links, adding this year where it is omitted", async () => {
	const page = fakePage([
		state([]),
		state([
			row(1, "Nov 12, 5:34 PM", "$330.00"),
			row(2, "Dec 3, 2097, 4:10 PM", "$22"),
		]),
	]);
	expect(await list.func(page, {})).toEqual([
		{
			number: "in_example1",
			date: "2098-11-12",
			amount: 330,
			currency: "USD",
			status: "Paid",
			pdf_url:
				"https://pay.stripe.com/invoice/acct_example/test_token1/pdf?s=ap",
		},
		{
			number: "in_example2",
			date: "2097-12-03",
			amount: 22,
			currency: "USD",
			status: "Paid",
			pdf_url:
				"https://pay.stripe.com/invoice/acct_example/test_token2/pdf?s=ap",
		},
	]);
	expect(page.visited).toEqual([
		"https://elevenlabs.io/app/subscription/invoices",
	]);
});

test("a signed-out page asks for sign-in at the invoice page", async () => {
	const page = fakePage([state([], { login: true })]);
	await expect(list.func(page, {})).rejects.toMatchObject({
		hint: "Please sign in at https://elevenlabs.io/app/subscription/invoices",
	});
	await expect(
		list.func(fakePage([state([], { host: "accounts.example.test" })]), {}),
	).rejects.toThrow();
});

test("changed columns, missing links, bad dates and future dates are refused", () => {
	expect(() =>
		projectElevenLabs(
			state([row(1, "Nov 12, 5:34 PM", "$1")], {
				headers: ["ID", "DATE", "STATUS", "AMOUNT"],
			}),
		),
	).toThrow("changed its columns");
	expect(() =>
		projectElevenLabs(
			state([
				{
					...row(1, "Nov 12, 5:34 PM", "$1"),
					links: ["https://elevenlabs.io/x"],
				},
			]),
		),
	).toThrow("lacks");
	expect(() =>
		projectElevenLabs(state([row(1, "Smarch 40, 5:34 PM", "$1")])),
	).toThrow("lacks");
	expect(() =>
		projectElevenLabs(
			state([row(1, "Nov 12, 2098, 5:34 PM", "$1")], { today: "2098-11-01" }),
		),
	).toThrow("future");
});

test("an empty invoice table is an empty result, not an empty list", async () => {
	await expect(list.func(fakePage([state([])]), {})).rejects.toThrow();
});

test("dates with and without a year", () => {
	expect(elevenLabsDate("Feb 3, 1:05 AM", 2098)).toBe("2098-02-03");
	expect(elevenLabsDate("Dec 18, 4:10 PM", 2099, "2099-01-05")).toBe(
		"2098-12-18",
	);
	expect(elevenLabsDate("Jan 1, 0:30 AM", 2099, "2099-01-01")).toBe(
		"2099-01-01",
	);
	expect(elevenLabsDate("Nov 30, 2097, 11:59 PM", 2098)).toBe("2097-11-30");
	expect(elevenLabsDate("Feb 30, 1:05 AM", 2098)).toBeNull();
	expect(elevenLabsDate("", 2098)).toBeNull();
});

test("credits read the remaining and total counter of the billing dialog", async () => {
	expect(parseCredits("123,456 credits / 500,000 credits")).toEqual({
		balance: 123456,
		unit: "credits",
		quota: 500000,
	});
	expect(parseCredits("1.234 credits / 5.000 credits")).toEqual({
		balance: 1234,
		unit: "credits",
		quota: 5000,
	});
	expect(parseCredits("12 credits")).toBeNull();
	expect(parseCredits("")).toBeNull();
	const page = fakePage([
		{
			host: "elevenlabs.io",
			path: "/app/subscription",
			login: false,
			value: "7 credits / 10 credits",
		},
	]);
	expect(await credits.func(page, {})).toEqual([
		{ balance: 7, unit: "credits", quota: 10 },
	]);
	expect(page.visited).toEqual([
		"https://elevenlabs.io/app/subscription?manage-subscription=true",
	]);
});

test("invoice-pdf refuses an invoice that is not listed", async () => {
	const page = fakePage([state([row(1, "Nov 12, 5:34 PM", "$1")])]);
	await expect(
		pdf.func(page, { number: "in_other", out: "/tmp/never-written.pdf" }),
	).rejects.toThrow("not in the ElevenLabs invoice list");
});

test("every command is a read", () => {
	for (const command of [list, credits, pdf])
		expect(command.access).toBe("read");
});

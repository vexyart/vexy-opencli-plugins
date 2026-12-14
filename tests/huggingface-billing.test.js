// this_file: tests/huggingface-billing.test.js
// Hugging Face invoice pages and Stripe-hosted details through a fake page. Synthetic data only.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { projectHuggingFacePage, readHuggingFaceInvoicePage } = await import(
	"../lib/huggingface-billing.js"
);
const { readHostedInvoiceLines } = await import("../lib/stripe-hosted.js");
await import("../vexy-huggingface.js");
const list = definitions.get("vexy-huggingface/invoices");
const pdf = definitions.get("vexy-huggingface/invoice-pdf");
const BASE = "https://huggingface.co/settings/billing/invoices";
const HEADERS = ["MONTH", "STATUS", "AMOUNT"];
const hosted = (n) => `https://invoice.stripe.com/i/acct_x/tok${n}`;
const state = (rows, next = "", extra = {}) => ({
	host: "huggingface.co",
	path: "/settings/billing/invoices",
	login: false,
	headers: HEADERS,
	rows,
	next,
	...extra,
});

function fakePage(pages, hostedLines) {
	let at = "";
	const visited = [];
	return {
		visited,
		async goto(url) {
			visited.push(url);
			at = url;
		},
		async wait() {},
		async evaluate(fn) {
			if (fn === readHuggingFaceInvoicePage) return pages[at];
			if (fn === readHostedInvoiceLines)
				return { host: "invoice.stripe.com", lines: hostedLines[at] ?? [] };
			throw new Error("unexpected callback");
		},
	};
}

test("all pages are read; numbers and dates come from the hosted pages", async () => {
	const pages = {
		[BASE]: state(
			[
				{ cells: ["January 2099", "Upcoming", "$1.00"], link: "" },
				{ cells: ["December 2098", "Paid", "$9.00"], link: hosted(1) },
			],
			`${BASE}?usage-p=1`,
		),
		[`${BASE}?usage-p=1`]: state(
			[
				{ cells: ["November 2098", "Paid", "$9.00"], link: hosted(2) },
				{ cells: ["May 2098", "Paid", "$2.00"], link: "" },
			],
			`${BASE}?usage-p=1`,
		),
	};
	const lines = {
		[hosted(1)]: ["Invoice number\tEX-0002", "Payment date\tDecember 2, 2098"],
		[hosted(2)]: ["Invoice number\tEX-0001", "Payment date\tNovember 2, 2098"],
	};
	const page = fakePage(pages, lines);
	expect(await list.func(page, {})).toEqual([
		{
			number: "EX-0002",
			date: "2098-12-02",
			amount: 9,
			currency: "USD",
			status: "Paid",
			pdf_url: "https://pay.stripe.com/invoice/acct_x/tok1/pdf?s=ap",
		},
		{
			number: "EX-0001",
			date: "2098-11-02",
			amount: 9,
			currency: "USD",
			status: "Paid",
			pdf_url: "https://pay.stripe.com/invoice/acct_x/tok2/pdf?s=ap",
		},
	]);
	expect(page.visited.slice(0, 2)).toEqual([BASE, `${BASE}?usage-p=1`]);
});

test("signed out asks for sign-in; changed columns fail", async () => {
	await expect(
		list.func(fakePage({ [BASE]: state([], "", { login: true }) }, {}), {}),
	).rejects.toMatchObject({
		hint: "Please sign in at https://huggingface.co/login",
	});
	expect(() =>
		projectHuggingFacePage(state([], "", { headers: ["DATE", "AMOUNT"] })),
	).toThrow("changed its columns");
	expect(() =>
		projectHuggingFacePage(
			state([{ cells: ["May 2098", "Paid", "n/a"], link: hosted(1) }]),
		),
	).toThrow("lacks an amount");
	await expect(
		list.func(fakePage({ [BASE]: state([]) }, {}), {}),
	).rejects.toThrow();
});

test("invoice-pdf refuses an unlisted invoice; every command is a read", async () => {
	const pages = {
		[BASE]: state([
			{ cells: ["December 2098", "Paid", "$9.00"], link: hosted(1) },
		]),
	};
	const page = fakePage(pages, {
		[hosted(1)]: ["Invoice number\tEX-1", "Payment date\tDecember 2, 2098"],
	});
	await expect(
		pdf.func(page, { number: "OTHER", out: "/tmp/never.pdf" }),
	).rejects.toThrow("not in the Hugging Face");
	for (const command of [list, pdf]) expect(command.access).toBe("read");
});

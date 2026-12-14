// this_file: tests/midjourney-billing.test.js
// Midjourney portal flow and Stripe-hosted invoice dates through a fake page. Synthetic data only.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const {
	projectPortalRow,
	readMidjourneyAccount,
	readPortalState,
	readPortalHistory,
	openMidjourneyPortal,
} = await import("../lib/midjourney-billing.js");
const { parseHostedInvoice, readHostedInvoiceLines } = await import(
	"../lib/stripe-hosted.js"
);
await import("../vexy-midjourney.js");
const list = definitions.get("vexy-midjourney/invoices");
const pdf = definitions.get("vexy-midjourney/invoice-pdf");
const hosted = (n) => `https://invoice.stripe.com/i/acct_example/tok${n}?s=ap`;

function fakePage({
	account = {
		host: "www.midjourney.com",
		path: "/account",
		login: false,
		invoices: true,
	},
	rows,
	dates,
}) {
	let location = "";
	const visited = [];
	return {
		visited,
		async goto(url) {
			visited.push(url);
			location = url;
		},
		async wait() {},
		async evaluate(fn) {
			if (fn === readMidjourneyAccount) return account;
			if (fn === openMidjourneyPortal) {
				location = "https://billing.midjourney.com/p/session/x";
				return true;
			}
			if (fn === readPortalState)
				return {
					host: new URL(location).host,
					path: "/p/session/x",
					history: "https://billing.midjourney.com/p/session/x/invoices",
				};
			if (fn === readPortalHistory)
				return { host: "billing.midjourney.com", rows, end: true };
			if (fn === readHostedInvoiceLines)
				return { host: "invoice.stripe.com", lines: dates[location] ?? [] };
			throw new Error("unexpected callback");
		},
	};
}

test("portal rows get their dates from the Stripe-hosted pages", async () => {
	const rows = [
		{
			href: hosted(1),
			lines: [
				"Pro Plan",
				"Paid",
				"ABC123-0002",
				"$30.00 USD",
				"No due date available",
			],
		},
		{
			href: hosted(1),
			lines: [
				"Pro Plan",
				"Paid",
				"ABC123-0002",
				"$30.00 USD",
				"No due date available",
			],
		},
		{
			href: hosted(2),
			lines: [
				"Credits",
				"Paid",
				"ABC123-0001",
				"$4.00 USD",
				"No due date available",
			],
		},
	];
	const dates = {
		[hosted(1)]: [
			"Invoice number\tABC123-0002",
			"Payment date\tDecember 1, 2098",
		],
		[hosted(2)]: ["Invoice number", "ABC123-0001", "Paid on Nov 3, 2098"],
	};
	const page = fakePage({ rows, dates });
	expect(await list.func(page, {})).toEqual([
		{
			number: "ABC123-0002",
			date: "2098-12-01",
			amount: 30,
			currency: "USD",
			status: "Paid",
			pdf_url: "https://pay.stripe.com/invoice/acct_example/tok1/pdf?s=ap",
		},
		{
			number: "ABC123-0001",
			date: "2098-11-03",
			amount: 4,
			currency: "USD",
			status: "Paid",
			pdf_url: "https://pay.stripe.com/invoice/acct_example/tok2/pdf?s=ap",
		},
	]);
	expect(page.visited[0]).toBe("https://www.midjourney.com/account");
});

test("a signed-out account page asks for sign-in; a mismatched hosted number fails", async () => {
	const signedOut = fakePage({
		account: {
			host: "www.midjourney.com",
			path: "/account",
			login: false,
			invoices: false,
		},
		rows: [],
		dates: {},
	});
	await expect(list.func(signedOut, {})).rejects.toMatchObject({
		hint: "Please sign in at https://www.midjourney.com/account",
	});
	const rows = [
		{ href: hosted(1), lines: ["Paid", "ABC123-0002", "$30.00 USD"] },
	];
	const mismatch = fakePage({
		rows,
		dates: {
			[hosted(1)]: [
				"Invoice number\tZZZ999-0001",
				"Payment date\tDecember 1, 2098",
			],
		},
	});
	await expect(list.func(mismatch, {})).rejects.toThrow("differs");
});

test("rows and hosted pages without their fields are refused", () => {
	expect(() =>
		projectPortalRow({ href: hosted(1), lines: ["Paid", "$1.00 USD"] }),
	).toThrow("lacks");
	expect(() =>
		projectPortalRow({
			href: "https://evil.example/i/a/b",
			lines: ["ABC123-0001", "$1.00 USD"],
		}),
	).toThrow("lacks");
	expect(parseHostedInvoice(["Invoice number\tA-1"])).toEqual({
		number: "A-1",
		date: null,
	});
	expect(parseHostedInvoice(["Invoice date", "March 2, 2098"])).toEqual({
		number: null,
		date: "2098-03-02",
	});
});

test("invoice-pdf refuses an unlisted invoice; every command is a read", async () => {
	const rows = [
		{ href: hosted(1), lines: ["Paid", "ABC123-0002", "$30.00 USD"] },
	];
	const page = fakePage({
		rows,
		dates: { [hosted(1)]: ["Payment date\tDecember 1, 2098"] },
	});
	await expect(
		pdf.func(page, { number: "OTHER-1", out: "/tmp/never.pdf" }),
	).rejects.toThrow("not in the Midjourney");
	for (const command of [list, pdf]) expect(command.access).toBe("read");
});

// this_file: tests/fal-magnific.test.js
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { definitions } from "./opencli-fixture.js";

await import("../vexy-fal.js");
await import("../vexy-magnific.js");

const { falCredits, falInvoicePdf, falInvoices, readFalTable } = await import(
	"../lib/fal.js"
);
const {
	magnificCredits,
	magnificInvoicePdf,
	magnificInvoices,
	readMagnificBilling,
} = await import("../lib/magnific.js");

const falInvoicePage = "https://fal.ai/dashboard/usage-billing/invoices";
const falCreditsPage = "https://fal.ai/dashboard/usage-billing/credits";
const magnificPage = "https://www.magnific.com/user/my-subscriptions";
const ORB = "https://invoices.withorb.com/view";
const MAGNIFIC_API = "https://www.magnific.com/user/api/my-subscriptions";

test("Fal and Magnific register three read-only background commands each", () => {
	for (const site of ["vexy-fal", "vexy-magnific"]) {
		for (const name of ["invoices", "invoice-pdf", "credits"]) {
			expect(definitions.get(`${site}/${name}`)).toMatchObject({
				access: "read",
				defaultWindowMode: "background",
				func: expect.any(Function),
			});
		}
	}
});

async function withPage(url, document, fetch, work) {
	const values = { document, location: new URL(url) };
	if (fetch) values.fetch = fetch;
	const previous = Object.entries(values).map(([name, value]) => {
		const original = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, {
			configurable: true,
			writable: true,
			value,
		});
		return [name, original];
	});
	try {
		return await work({
			evaluate: async (fn, ...args) => fn(...args),
			wait: () => Promise.resolve(),
		});
	} finally {
		for (const [name, original] of previous) {
			if (original) Object.defineProperty(globalThis, name, original);
			else delete globalThis[name];
		}
	}
}

function falDom() {
	let current = 0;
	let clicks = 0;
	let unrelatedClicks = 0;
	const cells = (values) => values.map((textContent) => ({ textContent }));
	const next = {
		textContent: "Next",
		getAttribute: () => null,
		get disabled() {
			return current === 1;
		},
		click() {
			current++;
			clicks++;
		},
	};
	const sibling = {
		textContent: "Change plan",
		getAttribute: () => null,
		click() {
			unrelatedClicks++;
		},
	};
	const scope = {
		get textContent() {
			return `Page ${current + 1} of 2`;
		},
		querySelectorAll: (selector) =>
			selector === "button" ? [next, sibling] : [],
	};
	const table = {
		parentElement: scope,
		querySelectorAll(selector) {
			if (selector === "th")
				return cells([
					"Date",
					"Payment",
					"Amount",
					"Invoice Number",
					"Invoice",
				]);
			if (selector !== "tbody tr") return [];
			return [
				{
					querySelectorAll(cellSelector) {
						if (cellSelector === "td")
							return cells([
								`Mar ${current + 1}, 2024`,
								"Paid",
								"$12.50",
								current ? "" : "sample-one",
								"",
							]);
						return [
							{ href: `${ORB}?token=synthetic-${current}` },
							{ href: "https://example.test/receipt" },
						];
					},
				},
			];
		},
	};
	return {
		document: {
			body: {},
			querySelector: () => null,
			querySelectorAll: (selector) => (selector === "table" ? [table] : []),
		},
		interactions: () => ({ clicks, unrelatedClicks }),
	};
}

test("Fal follows only its invoice Next control and normalizes both pages", async () => {
	const { document, interactions } = falDom();
	const rows = await withPage(falInvoicePage, document, null, falInvoices);
	expect(
		rows.map(({ date, amount, currency, status }) => ({
			date,
			amount,
			currency,
			status,
		})),
	).toEqual([
		{ date: "2024-03-01", amount: 12.5, currency: "USD", status: "Paid" },
		{ date: "2024-03-02", amount: 12.5, currency: "USD", status: "Paid" },
	]);
	expect(rows[0].number).toBe("sample-one");
	expect(rows[0]).not.toHaveProperty("number_missing");
	expect(rows[1]).toMatchObject({ number: "", number_missing: true });
	expect(interactions()).toEqual({ clicks: 1, unrelatedClicks: 0 });
});

test("Fal uses the explicit current balance label, not a random USD value", async () => {
	const doc = {
		querySelector: () => null,
		body: { innerText: "Top up $50\nCurrent balance\n$13.25\n" },
	};
	expect(await withPage(falCreditsPage, doc, null, falCredits)).toEqual([
		{ balance: 13.25, currency: "USD" },
	]);
});

test("Fal detects login and rejects foreign or relative download arguments", async () => {
	const doc = { querySelector: () => ({}), querySelectorAll: () => [] };
	await expect(
		withPage(falInvoicePage, doc, null, falInvoices),
	).rejects.toThrow();
	await expect(
		falInvoicePdf(
			{},
			{ url: "https://example.test/view?token=redacted", out: "/example.pdf" },
		),
	).rejects.toThrow();
	await expect(
		falInvoicePdf({}, { number: "safe", out: "relative.pdf" }),
	).rejects.toThrow();
});

test("Fal verifies the Next control is absent on a genuine empty table", async () => {
	const doc = {
		body: { innerText: "No invoices found" },
		querySelector: () => null,
		querySelectorAll: () => [],
	};
	const snapshot = await withPage(falInvoicePage, doc, null, () =>
		readFalTable(),
	);
	expect(snapshot.rows).toEqual([]);
	await expect(
		withPage(falInvoicePage, doc, null, falInvoices),
	).rejects.toMatchObject({ exitCode: 66 });
});

function magnificDoc(lines = "") {
	return { querySelector: () => null, body: { innerText: lines } };
}

function apiInvoice(id) {
	return {
		invoiceId: id,
		invoiceDate: "6/3/2024",
		invoiceAmountCalculated: 20.25,
		invoiceCurrency: "PLN",
		invoiceStatus: "Paid",
		billingAddress: "unneeded",
	};
}

test("Magnific follows the same-origin cursor endpoint and projects invoice fields", async () => {
	const requests = [];
	const fetch = async (url, opts) => {
		requests.push({ url, opts });
		return requests.length === 1
			? Response.json({
					invoices: [apiInvoice("sample-one")],
					hasMore: true,
					nextCursor: "sample cursor",
				})
			: Response.json({ invoices: [apiInvoice("sample-two")], hasMore: false });
	};
	const rows = await withPage(
		magnificPage,
		magnificDoc(),
		fetch,
		magnificInvoices,
	);
	expect(requests.map(({ url }) => url)).toEqual([
		`${MAGNIFIC_API}/invoices`,
		`${MAGNIFIC_API}/invoices?cursor=sample+cursor`,
	]);
	expect(requests[0].opts).toMatchObject({
		method: "GET",
		credentials: "same-origin",
		redirect: "manual",
	});
	expect(rows[0]).toEqual({
		number: "sample-one",
		date: "2024-06-03",
		amount: 20.25,
		currency: "PLN",
		status: "Paid",
		pdf_url: `${MAGNIFIC_API}/invoices/download?invoiceId=sample-one`,
	});
	expect(rows.map((row) => row.number)).toEqual(["sample-one", "sample-two"]);
});

test("Magnific rejects repeating cursors, authorization failures and foreign downloads", async () => {
	const stuck = async () =>
		Response.json({
			invoices: [apiInvoice("sample")],
			hasMore: true,
			nextCursor: "repeated",
		});
	await expect(
		withPage(magnificPage, magnificDoc(), stuck, magnificInvoices),
	).rejects.toThrow("pagination did not advance");
	const loggedOut = async () => new Response(null, { status: 401 });
	await expect(
		withPage(magnificPage, magnificDoc(), loggedOut, magnificInvoices),
	).rejects.toMatchObject({ exitCode: 77 });
	await expect(
		magnificInvoicePdf(
			{},
			{ url: "https://example.test/x", out: "/example.pdf" },
		),
	).rejects.toThrow();
});

test("Magnific credit metadata excludes unrelated API fields and distinguishes the available count", async () => {
	const fetch = async () =>
		Response.json({
			billing: { value: "unneeded billing" },
			paymentMethod: { value: "unneeded method" },
			purchases: [
				{
					purchaseStatus: "active",
					purchaseNextBillingDate: "2025-01-03T00:00:00Z",
					purchaseProduct: {
						productName: "Sample",
						productPrices: [{ amount: 7, currency: "PLN" }],
					},
				},
			],
		});
	const doc = magnificDoc("Sample - PLN 19/month\n1M total\nAvailable\n270K");
	const projected = await withPage(magnificPage, doc, fetch, () =>
		readMagnificBilling("plan"),
	);
	expect(JSON.stringify(projected)).not.toContain("unneeded");
	expect(await withPage(magnificPage, doc, fetch, magnificCredits)).toEqual([
		{
			balance: 270000,
			currency: "credits",
			plan: "Sample",
			renews_on: "2025-01-03",
			price: 19,
			price_currency: "PLN",
		},
	]);
});

async function withOutput(work) {
	const cache = resolve(import.meta.dir, "../.cache");
	await mkdir(cache, { recursive: true });
	const dir = await mkdtemp(join(cache, "portal-test-"));
	try {
		await work(join(dir, "invoice.pdf"));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

test.each([
	["URL", { url: `${ORB}?token=synthetic` }, `${ORB}?token=synthetic`],
	["number", { number: "sample-one" }, `${ORB}?token=synthetic-0`],
])(
	"Fal finds the verified Orb asset by %s and uses a cookie-free Node download",
	async (_label, input, hosted) => {
		const requested = [];
		const asset = "https://assets.withorb.com/invoice/sample/document";
		const fetch = async (value, options) => {
			requested.push({ url: String(value), options });
			return new Response("%PDF-synthetic Fal");
		};
		await withOutput(async (out) => {
			const { document } = falDom();
			const [receipt] = await withPage(
				falInvoicePage,
				document,
				fetch,
				(page) =>
					falInvoicePdf(
						{
							...page,
							goto(value) {
								expect(value).toBe(hosted);
								globalThis.location = new URL(value);
								globalThis.document = {
									querySelectorAll: () => [
										{ href: asset, textContent: "Download invoice" },
									],
								};
							},
						},
						{ ...input, out },
					),
			);
			expect(requested).toHaveLength(1);
			expect(requested[0].url).toBe(asset);
			expect(requested[0].options?.headers?.cookie).toBeUndefined();
			expect(receipt).toMatchObject({
				path: out,
				bytes: 18,
				sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
			});
			expect(await readFile(out, "utf8")).toBe("%PDF-synthetic Fal");
		});
	},
);

test("Magnific accepts a number and downloads only its same-origin PDF", async () => {
	const requested = [];
	const fetch = async (url, opts) => {
		requested.push({ url, opts });
		return new Response("%PDF-synthetic Magnific");
	};
	await withOutput(async (out) => {
		const [receipt] = await withPage(
			magnificPage,
			magnificDoc(),
			fetch,
			(page) => magnificInvoicePdf(page, { number: "sample-invoice", out }),
		);
		expect(requested).toHaveLength(1);
		expect(requested[0].url).toBe(
			`${MAGNIFIC_API}/invoices/download?invoiceId=sample-invoice`,
		);
		expect(requested[0].opts).toMatchObject({
			method: "GET",
			credentials: "include",
		});
		expect(receipt.path).toBe(out);
		expect(await readFile(out, "utf8")).toBe("%PDF-synthetic Magnific");
	});
});

test("Fal also lists older invoices that link straight to an Orb PDF asset", async () => {
	const cells = (values) => values.map((textContent) => ({ textContent }));
	const table = {
		parentElement: { textContent: "", querySelectorAll: () => [] },
		querySelectorAll: (selector) => {
			if (selector === "th")
				return cells(["Date", "Payment", "Amount", "Invoice"]);
			if (selector !== "tbody tr") return [];
			return [
				{
					querySelectorAll: (cellSelector) =>
						cellSelector === "td"
							? cells(["December 1st, 2025", "paid", "$12.50", ""])
							: [
									{
										href: "https://assets.withorb.com/invoice/synthetic/synthetic",
									},
								],
				},
			];
		},
	};
	const document = {
		body: {},
		querySelector: () => null,
		querySelectorAll: (s) => (s === "table" ? [table] : []),
	};
	const rows = await withPage(falInvoicePage, document, null, falInvoices);
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({
		number: "",
		number_missing: true,
		date: "2025-12-01",
		amount: 12.5,
		currency: "USD",
		status: "paid",
	});
	expect(rows[0].pdf_url).toStartWith("https://assets.withorb.com/invoice/");
});

async function withInvoiceUrl(value, work) {
	const prior = process.env.VEXY_INVOICE_URL;
	process.env.VEXY_INVOICE_URL = value;
	try {
		await work();
	} finally {
		if (prior === undefined) delete process.env.VEXY_INVOICE_URL;
		else process.env.VEXY_INVOICE_URL = prior;
	}
}

test("Fal uses the supplied environment asset URL without relisting invoices", async () => {
	const url = "https://assets.withorb.com/invoice/sample/document";
	const fetch = async (value) => {
		expect(String(value)).toBe(url);
		return new Response("%PDF-synthetic Fal");
	};
	await withOutput(async (out) =>
		withInvoiceUrl(url, async () => {
			const { document } = falDom();
			await withPage(falInvoicePage, document, fetch, ({ evaluate, ...page }) =>
				falInvoicePdf(
					{
						...page,
						evaluate(fn, ...args) {
							expect(fn).not.toBe(readFalTable);
							return evaluate(fn, ...args);
						},
					},
					{ out },
				),
			);
			expect(await readFile(out, "utf8")).toBe("%PDF-synthetic Fal");
		}),
	);
});

test("Magnific uses the supplied environment URL without listing invoices", async () => {
	const url = `${MAGNIFIC_API}/invoices/download?invoiceId=sample-invoice`;
	const fetch = async (value, { method }) => {
		expect(value).toBe(url);
		expect(method).toBe("GET");
		return new Response("%PDF-synthetic Magnific");
	};
	await withOutput(async (out) =>
		withInvoiceUrl(url, async () => {
			await withPage(magnificPage, magnificDoc(), fetch, (page) =>
				magnificInvoicePdf(page, { out }),
			);
			expect(await readFile(out, "utf8")).toBe("%PDF-synthetic Magnific");
		}),
	);
});

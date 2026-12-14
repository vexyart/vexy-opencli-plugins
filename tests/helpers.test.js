// this_file: tests/helpers.test.js
import { describe, expect, spyOn, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import "./opencli-fixture.js";
import { definitions } from "./opencli-fixture.js";
const { toIsoDate } = await import("../lib/dates.js");
const { invoiceInput } = await import("../lib/invoice-input.js");
const { classifyBillingLink } = await import("../lib/generic-billing.js");
const { assertHost, redactUrl } = await import("../lib/guard.js");
const { parseMoney } = await import("../lib/money.js");
const { collectOrbLinks } = await import("../lib/orb.js");
const { isStripeInvoiceUrl, toStripePdfUrl } = await import("../lib/stripe.js");
const { moneyAfterLabel, rowsByHeaders, textFollowingLabel } = await import(
	"../lib/table.js"
);
await import("../vexy-stripe.js");
await import("../vexy-cursor.js");
await import("../vexy-groq.js");
await import("../vexy-deepinfra.js");
await import("../vexy-cloudflare.js");
await import("../vexy-supabase.js");
await import("../vexy-backblaze.js");

describe("billing URL helpers", () => {
	test("host rules enforce HTTPS, reject credentials and anchor suffixes", () => {
		expect(
			assertHost("https://BILLING.example.com/path", ["billing.example.com"])
				.hostname,
		).toBe("billing.example.com");
		expect(
			assertHost("https://root.example.com", [".example.com"]).hostname,
		).toBe("root.example.com");
		expect(assertHost("https://example.com", [".example.com"]).hostname).toBe(
			"example.com",
		);
		for (const url of [
			"http://example.com",
			"https://notexample.com",
			"https://example.com.attacker.test",
			"https://abc@example.com",
			"https://example.com:8443/path",
			"/relative",
		]) {
			expect(() => assertHost(url, [".example.com"])).toThrow();
		}
	});

	test("redaction omits queries, fragments and capability-bearing Stripe paths", () => {
		expect(
			redactUrl("https://billing.example.com/invoices?token=sample#extra"),
		).toBe("https://billing.example.com/invoices");
		expect(
			redactUrl(
				"https://pay.stripe.com/invoice/acct_example/inv_example/pdf?s=ap",
			),
		).toBe("https://pay.stripe.com/[redacted]");
		expect(redactUrl("javascript:void(0)")).toBe("[invalid URL]");
	});

	test("Stripe rewrite handles both prefixes, suffixes and original query values", () => {
		const pdf =
			"https://pay.stripe.com/invoice/acct_example/inv_example/pdf?s=ap";
		for (const url of [
			"https://invoice.stripe.com/i/acct_example/inv_example?old=value",
			"https://pay.stripe.com/invoice/acct_example/inv_example#test",
			"https://pay.stripe.com/invoice/acct_example/inv_example/pdf?other=value",
		]) {
			expect(isStripeInvoiceUrl(url)).toBe(true);
			expect(toStripePdfUrl(url)).toBe(pdf);
		}
		const receipt =
			"https://pay.stripe.com/receipts/payment/acct_example/receipt_example";
		expect(isStripeInvoiceUrl(receipt)).toBe(false);
		for (const url of [
			receipt,
			"https://pay.stripe.com.example.com/invoice/acct_example/inv_example",
			"https://invoice.stripe.com/i/acct_example",
			"https://invoice.stripe.com/i/a/c%2Fb",
			"http://invoice.stripe.com/i/a/b",
			"https://pay.stripe.com:1234/invoice/a/b",
		]) {
			expect(() => toStripePdfUrl(url)).toThrow();
		}
	});

	test("classifies Stripe, Orb and allow-listed direct PDFs", () => {
		const allowed = ["billing.example.com"];
		expect(
			classifyBillingLink(
				"https://invoices.withorb.com/view?token=example",
				allowed,
			)?.kind,
		).toBe("orb_hosted");
		expect(
			classifyBillingLink(
				"https://assets.withorb.com/invoice/example/document",
				allowed,
			)?.kind,
		).toBe("orb_pdf");
		expect(
			classifyBillingLink("https://invoice.stripe.com/i/a/b", allowed)?.kind,
		).toBe("stripe_invoice");
		expect(
			classifyBillingLink(
				"https://pay.stripe.com/receipts/payment/a/b",
				allowed,
			),
		).toBeNull();
		expect(
			classifyBillingLink(
				"https://billing.example.com/billing/invoice-example.PDF?inline=1",
				allowed,
				/^\/billing\//,
			)?.kind,
		).toBe("pdf");
		expect(
			classifyBillingLink(
				"https://billing.example.com/invoice-example.pdf",
				allowed,
				/^\/billing\//,
			),
		).toBeNull();
		expect(
			classifyBillingLink(
				"https://billing.example.com/billing/invoice-terms.pdf",
				allowed,
				/^\/billing\//,
			),
		).toBeNull();
		expect(
			classifyBillingLink("https://malicious.test/evidence.pdf", allowed),
		).toBeNull();
		expect(
			classifyBillingLink("https://billing.example.com/change-plan", allowed),
		).toBeNull();
	});
});

describe("money and date normalization", () => {
	test("recognizes grouped, localized and signed amounts", () => {
		expect(parseMoney("$1,234.56")).toEqual({
			amount: 1234.56,
			currency: "USD",
		});
		expect(parseMoney("PLN 3,510")).toEqual({ amount: 3510, currency: "PLN" });
		expect(parseMoney("1.234,56 €")).toEqual({
			amount: 1234.56,
			currency: "EUR",
		});
		expect(parseMoney("1\u00a0234,56 zł")).toEqual({
			amount: 1234.56,
			currency: "PLN",
		});
		expect(parseMoney("($5)")).toEqual({ amount: -5, currency: "USD" });
		expect(parseMoney("-$5")).toEqual({ amount: -5, currency: "USD" });
		expect(parseMoney(0, "USD")).toEqual({ amount: 0, currency: "USD" });
		expect(parseMoney("12,34,567 USD")).toBeNull();
		expect(parseMoney("USD 2 EUR")).toBeNull();
		expect(parseMoney("no data")).toBeNull();
	});

	test("normalizes portal dates and rejects impossible days", () => {
		expect(toIsoDate("November 30, 2027")).toBe("2027-11-30");
		expect(toIsoDate("30 Nov 2027")).toBe("2027-11-30");
		expect(toIsoDate("11/30/2027")).toBe("2027-11-30");
		expect(toIsoDate("2024-02-29T23:15:00-03:00")).toBe("2024-02-29");
		expect(toIsoDate("2026-11-30 00:00:00")).toBe("2026-11-30");
		expect(toIsoDate("Sep 27, 2026, 10:22 AM")).toBe("2026-09-27");
		expect(toIsoDate("Nov 30, 2026, 11:00:00 GMT+1")).toBe("2026-11-30");
		expect(toIsoDate("December 1st, 2026")).toBe("2026-12-01");
		expect(toIsoDate("7. März 2026")).toBe("2026-03-07");
		expect(toIsoDate("9 Oktober 2026")).toBe("2026-10-09");
		expect(toIsoDate("7 października 2026 r.")).toBe("2026-10-07");
		expect(toIsoDate("07.10.2026")).toBe("2026-10-07");
		expect(toIsoDate("31.02.2026")).toBeNull();
		expect(toIsoDate("Foo 1, 2026")).toBeNull();
		expect(toIsoDate("2025-02-29")).toBeNull();
		expect(toIsoDate("02/30/2025")).toBeNull();
		expect(toIsoDate("today")).toBeNull();
	});
});

// Minimal DOM shim for test HTML fixtures. Adapter callbacks use the real browser DOM.
function fragment(html) {
	function parseNodes(contents, parentElement) {
		const nodes = [];
		for (const [, tag, attributes, body] of contents.matchAll(
			/<([a-z]+)([^>]*)>([\s\S]*?)<\/\1>/gi,
		)) {
			const node = {
				tag,
				parentElement,
				textContent: body.replace(/<[^>]*>/g, ""),
				href: attributes.match(/href="([^"]*)"/)?.[1],
				querySelectorAll(selector) {
					const selectors = selector.split(",");
					return this.children.flatMap((child) => {
						const matches =
							selectors.includes(child.tag) ||
							(selectors.includes("a[href]") &&
								child.tag === "a" &&
								child.href);
						return [
							...(matches ? [child] : []),
							...child.querySelectorAll(selector),
						];
					});
				},
				get rows() {
					return this.querySelectorAll("tr");
				},
				get cells() {
					return this.children.filter((child) =>
						["td", "th"].includes(child.tag),
					);
				},
				get tHead() {
					return this.children.find((child) => child.tag === "thead");
				},
				get tBodies() {
					return this.children.filter((child) => child.tag === "tbody");
				},
			};
			node.children = parseNodes(body, node);
			if (nodes.length) nodes.at(-1).nextElementSibling = node;
			nodes.push(node);
		}
		return nodes;
	}
	return parseNodes(`<body>${html}</body>`)[0];
}

test("reads cells by header name, nested links, and adjacent labels", () => {
	const root = fragment(`
    <p>API credit balance:</p><span>$12.30</span>
    <table><thead><tr><th> Cost </th><th>Invoice</th></tr></thead><tbody>
      <tr><td>12.30</td><td><a href="https://billing.example.com/invoice.pdf">View</a></td></tr>
      <tr><td>missing invoice cell</td></tr>
    </tbody></table>
  `);
	expect(rowsByHeaders(["Invoice", "cost"], root)).toEqual([
		{
			Invoice: {
				text: "View",
				links: [
					{ href: "https://billing.example.com/invoice.pdf", text: "View" },
				],
			},
			cost: { text: "12.30", links: [] },
		},
	]);
	expect(rowsByHeaders(["Unknown"], root)).toEqual([]);
	expect(textFollowingLabel("API credit balance", root)).toBe("$12.30");
	expect(textFollowingLabel("unknown", root)).toBeNull();
});

test("extracts Orb assets from an already loaded synthetic page", () => {
	const root = fragment(`
    <a href="https://assets.withorb.com/invoice/example/test">Download invoice</a>
    <a href="https://attacker.test/invoice/example/test">Download invoice</a>
    <a href="https://assets.withorb.com/receipt/example/test">Download receipt</a>
  `);
	expect(collectOrbLinks(root)).toEqual({
		invoice: "https://assets.withorb.com/invoice/example/test",
		receipt: "https://assets.withorb.com/receipt/example/test",
	});
});

test("each generic scaffold registers read-only commands and reports the login wall", async () => {
	for (const name of ["groq", "deepinfra", "supabase", "backblaze"]) {
		const site = `vexy-${name}`;
		for (const command of ["invoices", "invoice-pdf", "credits"]) {
			const entry = definitions.get(`${site}/${command}`);
			expect(entry).toMatchObject({
				access: "read",
				strategy: "cookie",
				defaultWindowMode: "background",
			});
			expect(entry.navigateBefore).toStartWith("https://");
			const page = {
				evaluate: async () => ({
					origin: new URL(entry.navigateBefore).origin,
					path: "/login",
					loggedOut: true,
				}),
			};
			const args = command === "invoice-pdf" ? { number: "fixture" } : {};
			await expect(entry.func(page, args)).rejects.toMatchObject({
				code: "AUTH_REQUIRED",
			});
		}
	}
	expect(definitions.get("vexy-stripe/invoice-pdf")).toMatchObject({
		access: "read",
		strategy: "public",
		browser: false,
	});
});

test("every root adapter passes OpenCLI 2.1 flat-module discovery", async () => {
	// OpenCLI discovery.ts scans the source of each root module before importing it.
	const discoverable =
		/\b(?:cli|registerSiteAuthCommands|onStartup|onBeforeExecute|onAfterExecute)\s*\(/;
	for (const file of await readdir(new URL("../", import.meta.url))) {
		if (!/^vexy-.*\.js$/.test(file)) continue;
		const module = new URL(`../${file}`, import.meta.url);
		expect(await readFile(module, "utf8"), file).toMatch(discoverable);
		await import(module.href);
		expect(
			[...definitions.keys()].some((key) =>
				key.startsWith(file.slice(0, -3) + "/"),
			),
			file,
		).toBe(true);
	}
	for (const site of [
		"openrouter",
		"openai",
		"anthropic",
		"fal",
		"magnific",
		"stripe",
		"cursor",
		"groq",
		"deepinfra",
		"supabase",
		"backblaze",
	]) {
		const name = `vexy-${site}`;
		expect(definitions.get(`${name}/invoice-pdf`)?.access).toBe("read");
	}
});

test("moneyAfterLabel skips explanatory prose and prefers the main section", () => {
	const walk = (texts) => ({
		createTreeWalker() {
			let i = -1;
			return {
				nextNode: () =>
					++i < texts.length ? { textContent: ` ${texts[i]} ` } : null,
			};
		},
	});
	const doc = (mainTexts, bodyTexts) => ({
		querySelector: () => (mainTexts ? walk(mainTexts) : null),
		body: walk(bodyTexts),
		createTreeWalker: (scope) => scope.createTreeWalker(),
	});
	const body = ["Credit balance", "$99", "Billing"];
	const main = [
		"Credit balance",
		"Purchased credits are used by the API.",
		"$5.00",
		"$20.00 promotional credit available",
	];
	expect(moneyAfterLabel("Credit balance", doc(main, body))).toBe("$5.00");
	expect(moneyAfterLabel("Credit balance", doc(null, body))).toBe("$99");
	expect(
		moneyAfterLabel(
			"Credit balance",
			doc(["Loading", "Credit balance", "Loading"], ["Loading"]),
		),
	).toBeNull();
});

test("reads the dedicated invoice URL input without spilling its value on conflict", () => {
	const key = "VEXY_INVOICE_URL";
	const previous = process.env[key];
	const sample =
		"https://billing.example.com/billing/invoice-example.pdf?unused=sample";
	try {
		delete process.env[key];
		expect(invoiceInput({ number: "INV-42" })).toEqual({
			url: undefined,
			number: "INV-42",
		});
		expect(invoiceInput({ url: sample })).toEqual({
			url: sample,
			number: undefined,
		});
		expect(invoiceInput({ url: sample, number: null })).toEqual({
			url: sample,
			number: undefined,
		});
		expect(invoiceInput({ url: "", number: "INV-42" })).toEqual({
			url: undefined,
			number: "INV-42",
		});
		process.env[key] = "";
		expect(invoiceInput({ url: null, number: "INV-42" })).toEqual({
			url: undefined,
			number: "INV-42",
		});
		process.env[key] = sample;
		expect(invoiceInput({})).toEqual({ url: sample, number: undefined });
		expect(invoiceInput({ url: "", number: null })).toEqual({
			url: sample,
			number: undefined,
		});
		for (const args of [{ number: "INV-42" }, { url: sample }]) {
			try {
				invoiceInput(args);
				throw new Error("Expected invoice source conflict");
			} catch (error) {
				expect(error.code).toBe("ARGUMENT");
				expect(error.message).not.toContain(sample);
			}
		}
	} finally {
		if (previous === undefined) delete process.env[key];
		else process.env[key] = previous;
	}
});

test("generic direct PDFs require a billing path, amount and date, and warnings contain only counts", async () => {
	const command = definitions.get("vexy-groq/invoices");
	const verified =
		"https://console.groq.com/settings/billing/invoice-valid.pdf";
	const invalidDate =
		"https://console.groq.com/settings/billing/invoice-malformed.pdf?unused=sample";
	const invalidPath = "https://console.groq.com/terms/invoice-terms.pdf";
	const document = {
		status: "Paid",
		cells: ["2026-03-10", "$12.30", "Paid"],
		text: "Invoice #INV-42",
	};
	const page = {
		evaluate: async (callback) => {
			if (callback.name === "readLogin")
				return {
					origin: "https://console.groq.com",
					host: "console.groq.com",
					path: "/settings/billing",
				};
			return [
				{ ...document, href: verified },
				{ ...document, cells: ["unreadable", "$12.30"], href: invalidDate },
				{ ...document, href: invalidPath },
			];
		},
	};
	const warn = spyOn(console, "warn").mockImplementation(() => {});
	try {
		expect(await command.func(page)).toEqual([
			{
				amount: 12.3,
				currency: "USD",
				date: "2026-03-10",
				number: "INV-42",
				status: "Paid",
				pdf_url: verified,
			},
		]);
		expect(warn.mock.calls).toEqual([
			["Skipped 2 unverified billing link(s)."],
		]);
		const download = definitions.get("vexy-groq/invoice-pdf");
		await expect(
			download.func(page, { url: invalidPath }),
		).rejects.toMatchObject({ code: "ARGUMENT" });
		await expect(
			download.func(page, { url: invalidDate }),
		).rejects.toMatchObject({ code: "ARGUMENT" });
	} finally {
		warn.mockRestore();
	}
});

test("generic foreign page redirects use auth and execution errors without URL values", async () => {
	const command = definitions.get("vexy-groq/invoices");
	const page = {
		evaluate: async () => ({
			origin: "https://foreign.example.com",
			host: "foreign.example.com",
			path: "/auth/sign-in",
		}),
	};
	await expect(command.func(page)).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
	});
	page.evaluate = async () => ({
		origin: "https://foreign.example.com",
		host: "foreign.example.com",
		path: "/landing",
	});
	await expect(command.func(page)).rejects.toMatchObject({
		code: "COMMAND_EXEC",
	});
});

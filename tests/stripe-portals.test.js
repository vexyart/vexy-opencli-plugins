// this_file: tests/stripe-portals.test.js
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { definitions } from "./opencli-fixture.js";

await import("../vexy-openai.js");
await import("../vexy-anthropic.js");
await import("../vexy-openrouter.js");

const invoiceLink = "https://invoice.stripe.com/i/acct_example/tok_example";
const invoicePdf =
	"https://pay.stripe.com/invoice/acct_example/tok_example/pdf?s=ap";
const cell = (text, href) => ({
	text,
	links: href ? [{ href, text: "View" }] : [],
});

test.each(["vexy-openai", "vexy-anthropic", "vexy-openrouter"])(
	"%s declares three background read commands",
	(site) => {
		for (const command of ["invoices", "invoice-pdf", "credits"]) {
			const definition = definitions.get(`${site}/${command}`);
			expect(definition.access).toBe("read");
			expect(definition.strategy).toBe("cookie");
			expect(definition.navigateBefore).toStartWith("https://");
			expect(definition.defaultWindowMode).toBe("background");
			expect(
				definition.columns.every((column) =>
					/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(column),
				),
			).toBe(true);
		}
	},
);

test("OpenAI extracts normalized rows and Stripe PDF links from the history table", async () => {
	const page = {
		wait: async () => {},
		evaluate: async (fn, headers) => {
			if (fn.name === "signedOut") return false;
			expect(fn.name).toBe("rowsByHeaders");
			expect(headers).toEqual(["Invoice", "Status", "Amount", "Created", ""]);
			return [
				{
					Invoice: cell("SAMPLE-001"),
					Status: cell("Paid"),
					Amount: cell("$1,234.56"),
					Created: cell("Jan 12, 2025, 10:22 AM"),
					"": cell("View", invoiceLink),
				},
			];
		},
	};
	expect(await definitions.get("vexy-openai/invoices").func(page)).toEqual([
		{
			number: "SAMPLE-001",
			date: "2025-01-12",
			amount: 1234.56,
			currency: "USD",
			status: "Paid",
			pdf_url: invoicePdf,
		},
	]);
});

test("Anthropic omits promo rows and uses the purchased-balance label", async () => {
	const page = {
		wait: async () => {},
		evaluate: async (fn, value) => {
			if (fn.name === "signedOut") return false;
			if (fn.name === "moneyAfterLabel") {
				expect(value).toBe("Credit balance");
				return "$30.00";
			}
			expect(value).toEqual([
				"Invoice number",
				"Status",
				"Cost",
				"Date",
				"Actions",
			]);
			const paid = {
				"Invoice number": cell("SAMPLE-002"),
				Status: cell("Paid"),
				Cost: cell("$20.00"),
				Date: cell("Jan 12, 2025"),
				Actions: cell("Download", invoicePdf),
			};
			return [{ ...paid, Actions: cell("") }, paid];
		},
	};
	const rows = await definitions.get("vexy-anthropic/invoices").func(page);
	expect(rows).toHaveLength(1);
	expect(rows[0].pdf_url).toBe(invoicePdf);
	expect(await definitions.get("vexy-anthropic/credits").func(page)).toEqual([
		{ balance: 30, currency: "USD" },
	]);
});

test("billing auth, empty results and invalid download arguments are typed", async () => {
	const listing = definitions.get("vexy-openai/invoices");
	const loggedOut = { evaluate: async () => true };
	await expect(listing.func(loggedOut)).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
	});
	const emptyTable = {
		wait: async () => {},
		evaluate: async (fn) => (fn.name === "signedOut" ? false : []),
	};
	await expect(listing.func(emptyTable)).rejects.toMatchObject({
		code: "EMPTY_RESULT",
	});
	const pdf = definitions.get("vexy-openai/invoice-pdf");
	await expect(
		pdf.func(null, {
			url: invoiceLink,
			number: "SAMPLE-001",
			out: "/example/output.pdf",
		}),
	).rejects.toMatchObject({ code: "ARGUMENT" });
});

function openRouterPage({
	rejectBody = false,
	early = true,
	delayTicks = 1,
	late = true,
	tickMs = 0,
	earlyPhases = early ? ["button", "fetch", "response body"] : [],
} = {}) {
	const requests = [];
	const attempts = [];
	const escaped = [];
	const lateActions = [];
	const timers = { count: 0 };
	// A throttled background tab: each short timer may take far longer on the page clock.
	const clock = { now: 10 };
	const previousOpen = () => escaped.push("popup");
	const window = { open: previousOpen, navigation: new EventTarget() };
	class Element {
		closest(selector) {
			return selector === "a" ? this : null;
		}
		click() {
			escaped.push("anchor");
		}
	}
	class HTMLAnchorElement extends Element {}
	const previousClick = HTMLAnchorElement.prototype.click;
	const path = "/api/frontend/v1/private/billing/credits/42/invoice-link";
	const origin = "https://openrouter.ai";
	const document = new EventTarget();
	const attempt = (phase, always = false) => {
		if (!always && !earlyPhases.includes(phase)) return;
		attempts.push(phase);
		window.open(invoiceLink);
		const anchor = new HTMLAnchorElement();
		anchor.click();
		const click = new Event("click", { cancelable: true });
		Object.defineProperty(click, "target", { value: anchor });
		if (document.dispatchEvent(click)) escaped.push("click");
		if (
			window.navigation.dispatchEvent(
				new Event("navigate", { cancelable: true }),
			)
		)
			escaped.push("navigation");
	};
	const button = {
		textContent: "View Invoice",
		type: "button",
		click() {
			attempt("button");
			requests.push(
				{ name: `https://outside.example${path}`, startTime: 11 },
				{ name: `${origin}${path}`, startTime: 11 },
			);
		},
	};
	const row = {
		querySelectorAll: (selector) => (selector === "button" ? [button] : []),
		cells: [{ textContent: "Jan 12, 2025" }, { textContent: "$20.00" }],
	};
	const section = {
		querySelectorAll: (selector) =>
			selector === "thead th"
				? [{ textContent: "Date" }, { textContent: "Amount" }]
				: [row],
	};
	document.querySelector = (selector) =>
		selector === '[aria-label="Recent Transactions"]' ? section : null;
	const page = {
		wait: async () => {},
		evaluate: (fn, ...args) =>
			runInNewContext(`(${fn.toString()})(...args)`, {
				args,
				document,
				window,
				Element,
				HTMLAnchorElement,
				URL,
				AbortSignal,
				DOMException,
				location: new URL(`${origin}/settings/credits`),
				performance: { now: () => clock.now, getEntriesByType: () => requests },
				// Let the pending original page action run on the next timer tick.
				setTimeout(resolve, milliseconds) {
					expect(milliseconds).toBeGreaterThan(0);
					timers.count++;
					clock.now += tickMs;
					// A pending page action runs once its own number of timer ticks has passed.
					for (const action of [...lateActions]) {
						if (--action.ticks <= 0) {
							lateActions.splice(lateActions.indexOf(action), 1);
							action.run();
						}
					}
					resolve();
				},
				fetch: async (url, opts) => {
					expect(url).toBe(path);
					expect(opts.method).toBe("GET");
					expect(opts.credentials).toBe("include");
					expect(opts.redirect).toBe("error");
					attempt("fetch");
					return {
						ok: true,
						async json() {
							await Promise.resolve();
							attempt("response body");
							if (late)
								lateActions.push({
									ticks: delayTicks,
									run: () => attempt("grace", true),
								});
							if (rejectBody)
								throw new SyntaxError("Synthetic response is invalid JSON");
							return { data: { url: invoiceLink } };
						},
					};
				},
			}),
	};
	const assertRestored = () => {
		// Time passes after the reader returns: a handler still pending now would escape.
		for (const action of lateActions.splice(0)) action.run();
		expect(attempts).toEqual([...earlyPhases, ...(late ? ["grace"] : [])]);
		expect(escaped).toEqual([]);
		expect(window.open).toBe(previousOpen);
		expect(HTMLAnchorElement.prototype.click).toBe(previousClick);
		expect(Object.hasOwn(HTMLAnchorElement.prototype, "click")).toBe(false);
		attempt("after restoration", true);
		expect(escaped).toEqual(["popup", "anchor", "click", "navigation"]);
	};
	return { page, assertRestored, timers };
}

test("OpenRouter suppresses the delayed invoice navigation until response body and grace finish", async () => {
	const { page, assertRestored } = openRouterPage();
	const rows = await definitions.get("vexy-openrouter/invoices").func(page);
	expect(rows).toEqual([
		{
			number: "42",
			date: "2025-01-12",
			amount: 20,
			currency: "USD",
			pdf_url: invoicePdf,
		},
	]);
	assertRestored();
});

test("OpenRouter keeps suppression until a slower page handler is observed", async () => {
	const { page, assertRestored, timers } = openRouterPage({
		early: false,
		delayTicks: 4,
	});
	const rows = await definitions.get("vexy-openrouter/invoices").func(page);
	expect(rows).toEqual([
		{
			number: "42",
			date: "2025-01-12",
			amount: 20,
			currency: "USD",
			pdf_url: invoicePdf,
		},
	]);
	// The observed handler, not the timeout, ends suppression: four polls plus one grace period.
	expect(timers.count).toBe(5);
	assertRestored();
});

test("OpenRouter ignores a popup opened synchronously inside the button click", async () => {
	// Only the page's late attempt, after the click returns, ends suppression.
	const { page, assertRestored, timers } = openRouterPage({
		earlyPhases: ["button"],
		delayTicks: 3,
	});
	await definitions.get("vexy-openrouter/invoices").func(page);
	expect(timers.count).toBe(4);
	assertRestored();
});

test("OpenRouter bounds the observed wait by the page clock when timers are throttled", async () => {
	// No late attempt ever comes, and each 50 ms poll takes a throttled second: stop near the 8 s timeout.
	const { page, assertRestored, timers } = openRouterPage({
		early: false,
		late: false,
		tickMs: 1000,
	});
	await definitions.get("vexy-openrouter/invoices").func(page);
	expect(timers.count).toBeLessThanOrEqual(10);
	assertRestored();
});

test("OpenRouter bounds the observed wait by the poll count when the page clock stands still", async () => {
	// 8 s of 50 ms polls, then one grace period.
	const { page, assertRestored, timers } = openRouterPage({
		early: false,
		late: false,
	});
	await definitions.get("vexy-openrouter/invoices").func(page);
	expect(timers.count).toBe(161);
	assertRestored();
});

test("OpenRouter also restores navigation stubs after the response body fails", async () => {
	const { page, assertRestored } = openRouterPage({ rejectBody: true });
	await expect(
		definitions.get("vexy-openrouter/invoices").func(page),
	).rejects.toMatchObject({ code: "COMMAND_EXEC" });
	assertRestored();
});

test("invoice-pdf by number writes a cookie-free, exclusive Stripe download", async () => {
	const cache = fileURLToPath(new URL("../.cache/", import.meta.url));
	await mkdir(cache, { recursive: true });
	const dir = await mkdtemp(join(cache, "stripe-portal-"));
	const out = join(dir, "invoice.pdf");
	const previousFetch = globalThis.fetch;
	try {
		const page = {
			wait: async () => {},
			evaluate: async (fn) =>
				fn.name === "signedOut"
					? false
					: [
							{
								Invoice: cell("SAMPLE-001"),
								Status: cell("Paid"),
								Amount: cell("$20.00"),
								Created: cell("Jan 12, 2025, 10:22 AM"),
								"": cell("View", invoiceLink),
							},
						],
		};
		globalThis.fetch = async (url, opts) => {
			expect(url).toBe(invoicePdf);
			expect(opts.method).toBe("GET");
			expect(opts.credentials).toBe("omit");
			expect(opts.headers).toBeUndefined();
			return new Response("%PDF-1.4 fixture");
		};
		const download = definitions.get("vexy-openai/invoice-pdf");
		const [result] = await download.func(page, { number: "SAMPLE-001", out });
		expect(result).toEqual({
			path: out,
			bytes: 16,
			sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
		});
		await expect(
			download.func(page, { url: invoiceLink, out }),
		).rejects.toMatchObject({ code: "COMMAND_EXEC" });
		expect(await readFile(out, "utf8")).toBe("%PDF-1.4 fixture");
	} finally {
		globalThis.fetch = previousFetch;
		await rm(dir, { recursive: true, force: true });
	}
});

test.each(["vexy-openai", "vexy-anthropic", "vexy-openrouter"])(
	"%s uses the invocation URL without relisting",
	async (site) => {
		const cache = fileURLToPath(new URL("../.cache/", import.meta.url));
		await mkdir(cache, { recursive: true });
		const dir = await mkdtemp(join(cache, "stripe-portal-env-"));
		const out = join(dir, "invoice.pdf");
		const previousFetch = globalThis.fetch;
		const previousUrl = process.env.VEXY_INVOICE_URL;
		process.env.VEXY_INVOICE_URL = invoiceLink;
		try {
			globalThis.fetch = async (url, opts) => {
				expect(url).toBe(invoicePdf);
				expect(opts.credentials).toBe("omit");
				return new Response("%PDF-1.4 fixture");
			};
			const download = definitions.get(`${site}/invoice-pdf`);
			const page = {
				async evaluate(fn) {
					expect(fn.name).toBe("signedOut");
					return false;
				},
			};
			const [result] = await download.func(page, { out });
			expect(result.path).toBe(out);
			expect(await readFile(out, "utf8")).toBe("%PDF-1.4 fixture");
		} finally {
			globalThis.fetch = previousFetch;
			if (previousUrl === undefined) delete process.env.VEXY_INVOICE_URL;
			else process.env.VEXY_INVOICE_URL = previousUrl;
			await rm(dir, { recursive: true, force: true });
		}
	},
);

test("Anthropic keeps credit-grant invoices hosted on invoice.stripe.com and waits out skeleton rows", async () => {
	let reads = 0;
	const paid = {
		"Invoice number": cell("SAMPLE-003"),
		Status: cell("Expired"),
		Cost: cell("$20.00"),
		Date: cell("Sep 4, 2025"),
		Actions: cell("View", invoiceLink),
	};
	const skeleton = {
		...paid,
		"Invoice number": cell(""),
		Cost: cell(""),
		Date: cell(""),
		Actions: cell(""),
	};
	const page = {
		wait: async () => {},
		evaluate: async (fn) => {
			if (fn.name === "signedOut") return false;
			reads += 1;
			return reads < 3 ? [skeleton] : [paid];
		},
	};
	const rows = await definitions.get("vexy-anthropic/invoices").func(page);
	expect(reads).toBe(3);
	expect(rows).toEqual([
		{
			number: "SAMPLE-003",
			date: "2025-09-04",
			amount: 20,
			currency: "USD",
			status: "Expired",
			pdf_url: invoicePdf,
		},
	]);
});

test("Cursor reads the Grok billing table it now redirects to", async () => {
	await import("../vexy-cursor.js");
	const list = definitions.get("vexy-cursor/invoices");
	expect(list.navigateBefore).toBe("https://cursor.com/dashboard?tab=billing");
	expect(definitions.get("vexy-cursor/credits")).toBeUndefined();
	const page = {
		wait: async () => {},
		evaluate: async (fn, headers) => {
			if (fn.name === "signedOut") return false;
			expect(headers).toEqual([
				"Reference",
				"Status",
				"Amount",
				"Date (UTC)",
				"Actions",
			]);
			return [
				{
					Reference: cell("SAMPLE-0002"),
					Status: cell("Paid"),
					Amount: cell("$20.00"),
					"Date (UTC)": cell("Nov 1, 2099"),
					Actions: cell("View", invoiceLink),
				},
				{
					Reference: cell("GRANT"),
					Status: cell("Paid"),
					Amount: cell("$0.00"),
					"Date (UTC)": cell("Oct 1, 2099"),
					Actions: cell(""),
				},
			];
		},
	};
	expect(await list.func(page, {})).toEqual([
		{
			number: "SAMPLE-0002",
			date: "2099-11-01",
			amount: 20,
			currency: "USD",
			status: "Paid",
			pdf_url: invoicePdf,
		},
	]);
});

// this_file: tests/generic.test.js
import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { definitions } from "./opencli-fixture.js";

const { creditRows, subscriptionRows } = await import("../generic/readers.js");

await import("../vexy-generic.js");

const origin = "https://account.example.test";
const args = { url: origin + "/billing", origins: origin };
const command = (name) => definitions.get("vexy-generic/" + name);

function node(tag, value = "", attributes = {}, children = []) {
	const element = {
		nodeType: 1,
		localName: tag,
		parentElement: null,
		id: attributes.id,
		href: attributes.href,
		children,
		get childElementCount() {
			return children.length;
		},
		get childNodes() {
			return [
				...(value ? [{ nodeType: 3, nodeValue: value }] : []),
				...children,
			];
		},
		get nextElementSibling() {
			const siblings = this.parentElement?.children;
			return siblings?.[siblings.indexOf(this) + 1];
		},
		getAttribute: (name) => attributes[name] ?? null,
		getClientRects: () => (attributes.hidden ? [] : [{}]),
		matches(selectors) {
			return selectors
				.split(",")
				.map((selector) => selector.trim())
				.some((selector) => {
					if (selector === ":disabled") return attributes.disabled === true;
					const parts =
						/^([a-z0-9]+)?(?:\[([a-z-]+)(?:(\*=|=)"([^"]+)")?\])?$/.exec(
							selector,
						);
					if (!parts)
						throw new Error("Unsupported fixture selector: " + selector);
					const [, expectedTag, name, operator, expected] = parts;
					if (expectedTag && tag !== expectedTag) return false;
					if (!name) return true;
					if (operator === "=") return attributes[name] === expected;
					if (operator === "*=")
						return String(attributes[name]).includes(expected);
					return name in attributes;
				});
		},
		closest(selectors) {
			for (
				let candidate = this;
				candidate;
				candidate = candidate.parentElement
			) {
				if (candidate.matches(selectors)) return candidate;
			}
			return null;
		},
		querySelectorAll(selectors) {
			return children.flatMap((child) => [
				...(child.matches(selectors) ? [child] : []),
				...child.querySelectorAll(selectors),
			]);
		},
	};
	for (const child of children) child.parentElement = element;
	return element;
}

function browser(children, { redirected, onDom } = {}) {
	const document = node("body", "", {}, children);
	const visited = [];
	return {
		visited,
		async goto(url) {
			visited.push(url);
		},
		evaluate(fn, config) {
			const location = new URL(redirected ?? visited.at(-1));
			const fixtureDocument = {
				body: document,
				querySelectorAll(selectors) {
					onDom?.();
					return document.querySelectorAll(selectors);
				},
			};
			return runInNewContext(`(${fn.toString()})(config)`, {
				config,
				location,
				document: fixtureDocument,
				URL,
				getComputedStyle: () => ({ visibility: "visible" }),
			});
		},
	};
}

const link = (href, value = "Download invoice") => node("a", value, { href });
const cell = (value) => node("td", value);
const pair = (label, value) =>
	node("dl", "", {}, [node("dt", label), node("dd", value)]);

test("all generic adapters register ephemeral background read commands with no automatic navigation", () => {
	for (const name of ["invoices", "credits", "keys-page", "subscriptions"]) {
		expect(command(name)).toMatchObject({
			access: "read",
			strategy: "cookie",
			navigateBefore: false,
			siteSession: "ephemeral",
			defaultWindowMode: "background",
		});
	}
});

test("invoice listing harvests Stripe, Orb, Paddle, Lemon Squeezy and in-scope plain PDFs", async () => {
	const stripe = "https://invoice.stripe.com/i/acct_example/tok_example";
	const orb = "https://invoices.withorb.com/view?token=sample";
	const paddle = "https://my.paddle.com/invoice/sample";
	const lemon = "https://app.lemonsqueezy.com/orders/sample/receipt";
	const direct = origin + "/downloads/march.pdf";
	const purchase = (href) =>
		node("tr", "", {}, [
			cell("2026-03-03"),
			cell("USD 3.00"),
			node("td", "", {}, [link(href)]),
		]);
	const page = browser([
		node("tr", "", {}, [
			cell("Invoice #TEST-1"),
			cell("Mar 3, 2026"),
			cell("EUR 19.99"),
			cell("Paid"),
			node("td", "", {}, [link(stripe)]),
		]),
		...[
			orb,
			paddle,
			lemon,
			direct,
			direct,
			origin + "/terms.pdf",
			"https://outside.example.test/invoices/sample.pdf",
			"https://checkout.paddle.com/buy/sample",
			"https://my.paddle.com/buy/sample",
			"https://app.lemonsqueezy.com/checkout/sample",
		].map(purchase),
	]);
	expect(await command("invoices").func(page, args)).toEqual([
		{
			number: "TEST-1",
			date: "2026-03-03",
			amount: 19.99,
			currency: "EUR",
			status: "Paid",
			pdf_url:
				"https://pay.stripe.com/invoice/acct_example/tok_example/pdf?s=ap",
			generic: true,
		},
		{
			date: "2026-03-03",
			amount: 3,
			currency: "USD",
			number_missing: true,
			pdf_url: orb,
			generic: true,
		},
		{
			date: "2026-03-03",
			amount: 3,
			currency: "USD",
			number_missing: true,
			pdf_url: paddle,
			generic: true,
		},
		{
			date: "2026-03-03",
			amount: 3,
			currency: "USD",
			number_missing: true,
			pdf_url: lemon,
			generic: true,
		},
		{
			date: "2026-03-03",
			amount: 3,
			currency: "USD",
			number_missing: true,
			pdf_url: direct,
			generic: true,
		},
	]);
	expect(page.visited).toEqual([args.url]);
});

test("arbitrary PDFs off billing paths produce an empty listing result", async () => {
	const page = browser([link(origin + "/general-guide.pdf")]);
	expect(
		await command("invoices").func(page, {
			target: origin + "/docs",
			origins: origin,
		}),
	).toMatchObject([{ diagnostics: expect.any(Object) }]);
});

test("wrong scheme, embedded credentials and exact origin mismatches fail before navigation", async () => {
	const page = browser([]);
	const credentials = new URL(origin + "/billing");
	credentials.username = "guest";
	credentials.password = "opaque";
	for (const url of [
		"http://account.example.test/billing",
		credentials.href,
		"https://account.example.test:8443/billing",
		"https://sub.account.example.test/billing",
	]) {
		await expect(
			command("credits").func(page, { ...args, url }),
		).rejects.toMatchObject({ code: "ARGUMENT" });
	}
	await expect(
		command("credits").func(page, { ...args, origins: origin + "/billing" }),
	).rejects.toMatchObject({ code: "ARGUMENT" });
	expect(page.visited).toEqual([]);
});

test("redirected pages never read DOM outside the configured origins", async () => {
	const onDom = () => {
		throw new Error("Foreign DOM inspection attempted");
	};
	const blocked = browser([], {
		redirected: "https://other.example.test/billing",
		onDom,
	});
	await expect(command("credits").func(blocked, args)).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
	});
	const login = browser([], {
		redirected: "https://auth.example.test/sign-in",
		onDom,
	});
	await expect(command("credits").func(login, args)).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
	});
	expect(await command("keys-page").func(login, args)).toEqual([
		{ login_required: true, create_key_visible: false },
	]);
	const billingOrigin = "https://billing.example.test";
	const registered = browser([pair("Credit balance", "EUR 21.30")], {
		redirected: billingOrigin + "/billing",
	});
	expect(
		await command("credits").func(registered, {
			...args,
			origins: origin + "," + billingOrigin,
		}),
	).toMatchObject([{ balance: 21.3, label: "credit balance" }]);
});

test("navigation and malformed observations expose typed diagnostics with fixed messages", async () => {
	const marker = "https://other.example.test/?private=synthetic";
	await expect(
		command("credits").func(
			{
				goto: async () => {
					throw new Error(marker);
				},
			},
			args,
		),
	).rejects.toMatchObject({
		code: "NAVIGATION",
		message: "Could not open the registered service page.",
	});
	await expect(
		command("credits").func(
			{ goto: async () => {}, evaluate: async () => marker },
			args,
		),
	).rejects.toMatchObject({
		code: "BAD_OUTPUT",
		message: "The service page returned an invalid observation.",
	});
});

test("keys-page returns booleans and never reads secret-looking elements or clicks controls", async () => {
	const ignored = node("button", "", { class: "api-key-value" });
	const clipboard = node("button", "", {
		"data-clipboard-text": "SYNTHETIC_SECRET_MARKER",
	});
	const keyElement = node("button", "", { "data-testid": "api-key" });
	const secret = node("code");
	for (const element of [ignored, clipboard, keyElement, secret]) {
		Object.defineProperty(element, "childNodes", {
			get() {
				throw new Error("Secret marker read");
			},
		});
	}
	const create = node("button", "Create API key");
	create.click = () => {
		throw new Error("Create key control clicked");
	};
	const signedIn = browser([ignored, clipboard, keyElement, secret, create]);
	expect(await command("keys-page").func(signedIn, args)).toEqual([
		{ login_required: false, create_key_visible: true },
	]);
	const hidden = browser([
		node("button", "Create API key", { hidden: true }),
		ignored,
	]);
	expect(await command("keys-page").func(hidden, args)).toEqual([
		{ login_required: false, create_key_visible: false },
	]);
	const signedOut = browser([node("input", "", { type: "password" })]);
	expect(await command("keys-page").func(signedOut, args)).toEqual([
		{ login_required: true, create_key_visible: false },
	]);
});

test("credit and subscription results require explicit visible labels", async () => {
	const page = browser([
		node("p", "Your last invoice was $30.00"),
		pair("Credit balance", "EUR 21.30"),
		pair("Current plan", "Professional Plus"),
		node("p", "Renews on: November 30, 2026"),
		pair("Plan price", "EUR 15.50 per month"),
	]);
	expect(await command("credits").func(page, args)).toEqual([
		{
			balance: 21.3,
			unit: "EUR",
			currency: "EUR",
			label: "credit balance",
			credit_kind: "balance",
			plan: "Professional Plus",
			renewal_date: "2026-11-30",
			confidence: "low",
			generic: true,
		},
	]);
	expect(await command("subscriptions").func(page, args)).toEqual([
		{
			plan: "Professional Plus",
			renewal_date: "2026-11-30",
			price: 15.5,
			currency: "EUR",
			confidence: "low",
			generic: true,
		},
	]);
	const unlabelled = browser([
		node("p", "Professional plan will renew soon: $15.50"),
	]);
	expect(await command("subscriptions").func(unlabelled, args)).toEqual([
		{ diagnostics: expect.any(Object) },
	]);
	const priceOnly = browser([pair("Plan price", "EUR 15.50")]);
	expect(await command("subscriptions").func(priceOnly, args)).toEqual([
		{ diagnostics: expect.any(Object) },
	]);
	const recurring = browser([
		pair("Billing cycle", "Monthly"),
		pair("Subscription status", "Active"),
	]);
	expect(await command("subscriptions").func(recurring, args)).toEqual([
		{
			plan_status: "Active",
			billing_period: "Monthly",
			confidence: "low",
			generic: true,
		},
	]);
	expect(await command("credits").func(recurring, args)).toEqual([
		{ subscription_observed: true, diagnostics: expect.any(Object) },
	]);
	const unitOnly = browser([pair("Remaining credits", "100")]);
	expect(await command("credits").func(unitOnly, args)).toEqual([
		{
			balance: 100,
			unit: "credits",
			label: "remaining credits",
			credit_kind: "balance",
			confidence: "low",
			generic: true,
		},
	]);
});

const fields = (...items) => items.map(([label, value]) => ({ label, value }));

test("subscription evidence chooses a marked plan over competing tiers", () => {
	const comparison = fields(["Tier", "Starter"], ["Tier", "Scale"]);
	expect(subscriptionRows(comparison)).toEqual([]);
	expect(subscriptionRows(fields(["Plan", "Price"]))).toEqual([]);
	expect(subscriptionRows(fields(["Status", "Active"]))).toEqual([]);
	expect(
		subscriptionRows(
			fields(["Subscription status", "Read our customer feedback"]),
		),
	).toEqual([]);
	expect(
		subscriptionRows([
			...comparison,
			...fields(
				["Your plan", "Pay as you go"],
				["Next invoice", "27.03.2027"],
				["Status", "Active"],
			),
		]),
	).toMatchObject([
		{
			plan: "Pay as you go",
			plan_kind: "usage_based",
			renewal_date: "2027-03-27",
			plan_status: "Active",
		},
	]);
});

test("localized subscription events and status resolve to intentional fields", () => {
	expect(
		subscriptionRows(
			fields(
				["Aktualny plan", "Darmowy"],
				["Koniec okresu próbnego", "27 marca 2027"],
				["Status subskrypcji", "Aktywna"],
				["Cykl rozliczeniowy", "miesięczny"],
			),
		),
	).toMatchObject([
		{
			plan: "Darmowy",
			trial_end_date: "2027-03-27",
			plan_status: "Aktywna",
			billing_period: "miesięczny",
		},
	]);
	expect(
		subscriptionRows(
			fields(
				["Aktiver Tarif", "Plus"],
				["Nächste Zahlung", "27. März 2027"],
				["Kündigungsdatum", "28.03.2027"],
			),
		),
	).toMatchObject([
		{
			plan: "Plus",
			renewal_date: "2027-03-27",
			cancellation_date: "2027-03-28",
		},
	]);
});

test("balance, usage and spend limits remain distinct and require a labelled amount", () => {
	expect(
		creditRows(fields(["Pozostałe kredyty", "120 kredytów"])),
	).toMatchObject([{ balance: 120, unit: "credits", credit_kind: "balance" }]);
	expect(
		creditRows(fields(["Usage this period", "12 / 100 credits"])),
	).toMatchObject([{ balance: 12, unit: "credits", credit_kind: "usage" }]);
	expect(
		creditRows(fields(["Monatliches Ausgabenlimit", "10,50 € pro Monat"])),
	).toMatchObject([
		{ balance: 10.5, currency: "EUR", credit_kind: "spend_limit" },
	]);
	expect(
		creditRows(
			fields(
				["Plan price", "$30.00"],
				["Usage this period", "Buy credits to continue"],
			),
		),
	).toEqual([]);
	expect(
		creditRows(fields(["Plan credits", "100"], ["Plan credits", "1,000"])),
	).toEqual([]);
});

test("diagnostic redirects retain only the enum and never inspect a foreign host", async () => {
	const onDom = () => {
		throw new Error("Foreign DOM inspection attempted");
	};
	for (const name of ["subscriptions", "credits", "invoices"]) {
		const offsite = browser([], {
			redirected: "https://auth.example.test/somewhere?value=hidden",
			onDom,
		});
		expect(
			await command(name).func(offsite, { ...args, observation: "true" }),
		).toEqual([{ login_required: true, page_relation: "other_host" }]);
		const auth = browser([], {
			redirected: origin + "/auth?value=hidden",
			onDom,
		});
		expect(
			await command(name).func(auth, { ...args, observation: "true" }),
		).toEqual([
			{ login_required: true, page_relation: "same_host_other_path" },
		]);
		const port = browser([], { redirected: origin + ":8443/billing", onDom });
		expect(
			await command(name).func(port, { ...args, observation: "true" }),
		).toEqual([{ login_required: true, page_relation: "other_host" }]);
		const insecure = browser([], {
			redirected: origin.replace("https", "http") + "/billing",
			onDom,
		});
		expect(
			await command(name).func(insecure, { ...args, observation: "true" }),
		).toEqual([{ navigation_blocked: true, page_relation: "same" }]);
	}
});

test("keys reads authenticated settings paths and keeps the login route blocked", async () => {
	const keys = command("keys-page");
	const target = origin + "/settings/auth/api-keys";
	expect(
		await keys.func(browser([node("button", "Create API key")]), {
			...args,
			url: target,
		}),
	).toEqual([{ login_required: false, create_key_visible: true }]);
	expect(
		await keys.func(browser([], { redirected: origin + "/auth/login" }), {
			...args,
			url: target,
		}),
	).toEqual([{ login_required: true, create_key_visible: false }]);
});

test("generic adapters load without the OpenCLI peer installed", () => {
	const cwd = mkdtempSync(join(tmpdir(), "vexy-plugin-"));
	try {
		for (const name of [
			"generic",
			"lib",
			"vexy-generic.js",
			"tests/generic.test.js",
			"tests/opencli-fixture.js",
		]) {
			cpSync(join(import.meta.dir, "..", name), join(cwd, name), {
				recursive: true,
			});
		}
		writeFileSync(join(cwd, "bunfig.toml"), '[install]\nauto = "disable"\n');
		const run = Bun.spawnSync(
			[
				process.execPath,
				"test",
				"tests/generic.test.js",
				"-t",
				"all generic adapters register",
			],
			{ cwd, timeout: 5000 },
		);
		expect(run.exitCode, run.stderr.toString()).toBe(0);
		expect(run.stderr.toString()).toContain("1 pass");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test.each([{ readonly: true }, { disabled: true }])(
	"keys-page ignores a masked display %j",
	async (attributes) => {
		const page = browser([
			node("input", "", { type: "password", ...attributes }),
		]);
		expect(await command("keys-page").func(page, args)).toEqual([
			{ login_required: false, create_key_visible: false },
		]);
	},
);

test("keys-page separates signed-in password changes from login forms", async () => {
	const keys = command("keys-page");
	for (const [action, label, login] of [
		["/settings", "Change password", false],
		["/login", "Continue", true],
		["/signin", "Continue", true],
		["/session", "Sign in", true],
	]) {
		const form = node("form", "", { action }, [
			node("input", "", { type: "password" }),
			node("button", label),
		]);
		const page = browser([node("button", "Create API key"), form]);
		expect(await keys.func(page, args)).toEqual([
			{ login_required: login, create_key_visible: !login },
		]);
	}
});

test("keys-page still recognizes a visible login action before a password is requested", async () => {
	const page = browser([node("form", "", { action: "/login?next=keys" })]);
	expect(await command("keys-page").func(page, args)).toEqual([
		{ login_required: true, create_key_visible: false },
	]);
});

test("keys-page recognizes sign out without a create button", async () => {
	const form = node("form", "", { action: "/settings" }, [
		node("input", "", { type: "password" }),
		node("button", "Change password"),
	]);
	expect(
		await command("keys-page").func(
			browser([link("/exit", "Sign out"), form]),
			args,
		),
	).toEqual([{ login_required: false, create_key_visible: false }]);
});

test.each(["readonly", "disabled"])(
	"keys-page detects a %s inline login",
	async (attribute) => {
		const form = node("form", "", { action: "/session" }, [
			node("input", "", { type: "email" }),
			node("input", "", { type: "password", [attribute]: true }),
			node("button", attribute === "readonly" ? "Sign in" : "Log in"),
		]);
		expect(await command("keys-page").func(browser([form]), args)).toEqual([
			{ login_required: true, create_key_visible: false },
		]);
	},
);

test.each([
	"Sign in to all your devices again after the change.",
	"Sign in to your other devices again.",
])("keys-page ignores password-change advice %p", async (advice) => {
	const form = node("form", "", { action: "/account/password" }, [
		node("p", advice),
		node("input", "", { type: "password" }),
		node("button", "Update password"),
	]);
	const page = browser([
		node("button", "Create API key"),
		link("/exit", "Sign out"),
		form,
	]);
	expect(await command("keys-page").func(page, args)).toEqual([
		{ login_required: false, create_key_visible: true },
	]);
});

test("keys-page still reads an exact sign-in paragraph inside a form as a login", async () => {
	const form = node("form", "", {}, [
		node("p", "Sign in"),
		node("input", "", { type: "password", readonly: true }),
	]);
	expect(await command("keys-page").func(browser([form]), args)).toEqual([
		{ login_required: true, create_key_visible: false },
	]);
});

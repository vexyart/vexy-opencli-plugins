// this_file: tests/generic-billing-pages.test.js
import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { definitions } from "./opencli-fixture.js";

await import("../vexy-generic.js");

const origin = "https://billing.example.test";
const commands = ["subscriptions", "credits"].map((name) =>
	definitions.get("vexy-generic/" + name),
);
const args = { url: origin + "/billing", origins: origin };
const voidTags = new Set(["br", "img", "input", "hr"]);
const entities = { lt: "<", gt: ">", quot: '"', amp: "&" };
const decode = (value) =>
	value.replace(/&(lt|gt|quot|amp);/g, (_, key) => entities[key]);
const srcdoc = (markup) =>
	markup.replace(
		/[&<">]/g,
		(char) =>
			"&" + Object.keys(entities).find((key) => entities[key] === char) + ";",
	);

// Only the markup used by these local tests is modeled, with no network or actions.
function syntheticDocument(markup, documentOrigin = origin, onClick) {
	const inline = new Set(
		"a,abbr,b,em,i,label,mark,s,small,span,strong,sub,sup,time".split(","),
	);
	const document = {
		defaultView: {
			origin: documentOrigin,
			getComputedStyle: (element) => ({
				visibility: "visible",
				display:
					/display:\s*([\w-]+)/.exec(element.attrs.style ?? "")?.[1] ??
					(inline.has(element.tag) ? "inline" : "block"),
			}),
		},
	};
	class Element {
		nodeType = 1;
		ownerDocument = document;
		childNodes = [];
		shadowRoot = null;
		constructor(tag, attrs = {}) {
			this.tag = this.localName = tag;
			this.attrs = attrs;
		}
		get children() {
			return this.childNodes.filter((node) => node.nodeType === 1);
		}
		get childElementCount() {
			return this.children.length;
		}
		get parentElement() {
			return this.parentNode?.nodeType === 1 ? this.parentNode : null;
		}
		get previousElementSibling() {
			const siblings = this.parentNode?.children;
			return siblings?.[siblings.indexOf(this) - 1];
		}
		get nextElementSibling() {
			const siblings = this.parentNode?.children;
			return siblings?.[siblings.indexOf(this) + 1];
		}
		append(child) {
			child.parentNode = this;
			this.childNodes.push(child);
		}
		contains(candidate) {
			return (
				this === candidate ||
				this.children.some((child) => child.contains(candidate))
			);
		}
		getRootNode() {
			return this.parentNode?.getRootNode() ?? this;
		}
		get href() {
			return this.attrs.href && new URL(this.attrs.href, origin).href;
		}
		getAttribute(name) {
			return this.attrs[name] ?? null;
		}
		get value() {
			throw new Error("Controls may not be read");
		}
		click() {
			if (!onClick) throw new Error("The adapter may not click");
			onClick(this);
		}
		getClientRects() {
			return this.attrs.hidden !== undefined ||
				this.attrs.style === "display:none"
				? []
				: [{}];
		}
		matches(selectors) {
			return selectors.split(",").some((selector) => {
				if (selector === ":disabled") return "disabled" in this.attrs;
				const parts =
					/^([a-z0-9]+)?(?:\[([a-z-]+)(?:(\*=|=)"([^"]+)")?\])?$/.exec(
						selector.trim(),
					);
				if (!parts)
					throw new Error("Unsupported fixture selector: " + selector);
				const [, tag, attribute, operator, value] = parts;
				if (tag && this.tag !== tag) return false;
				if (!attribute) return true;
				if (operator === "=") return this.attrs[attribute] === value;
				if (operator === "*=")
					return String(this.attrs[attribute]).includes(value);
				return attribute in this.attrs;
			});
		}
		closest(selectors) {
			for (let element = this; element; element = element.parentElement) {
				if (element.matches(selectors)) return element;
			}
			return null;
		}
		querySelectorAll(selectors) {
			return this.children.flatMap((child) => [
				...(child.matches(selectors) ? [child] : []),
				...child.querySelectorAll(selectors),
			]);
		}
	}
	document.body = new Element("body");
	document.querySelectorAll = (selectors) =>
		document.body.querySelectorAll(selectors);
	document.getElementById = (id) =>
		document.querySelectorAll("[id]").find((node) => node.attrs.id === id);
	const stack = [document.body];
	for (const token of markup.match(/<[^>]+>|[^<]+/g) ?? []) {
		if (token.startsWith("</")) {
			const element = stack.pop();
			if (element.tag !== token.slice(2, -1))
				throw new Error("Mismatched fixture markup");
			continue;
		}
		const parent = stack.at(-1);
		if (!token.startsWith("<")) {
			parent.append({ nodeType: 3, nodeValue: decode(token) });
			continue;
		}
		const [, tag, raw] = /^<([a-z0-9-]+)([^>]*)>$/.exec(token);
		const attrs = Object.fromEntries(
			[...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [
				key,
				decode(value ?? ""),
			]),
		);
		const element = new Element(tag, attrs);
		if (tag === "template" && attrs.shadowrootmode === "open") {
			element.nodeType = 11;
			element.host = parent;
			parent.shadowRoot = element;
		} else {
			parent.append(element);
		}
		if (tag === "iframe" && attrs.srcdoc !== undefined)
			element.contentDocument = syntheticDocument(attrs.srcdoc);
		if (tag === "iframe" && attrs.src && !attrs.srcdoc) {
			element.contentDocument = {
				defaultView: { origin: new URL(attrs.src).origin },
				get body() {
					throw new Error("Foreign frame content may not be read");
				},
			};
		}
		if (!voidTags.has(tag)) stack.push(element);
	}
	if (stack.length !== 1) throw new Error("Unclosed fixture markup");
	return document;
}

function fixture(
	markup,
	{ hydrateAfter, hydrated, pathname = "/billing", onClick } = {},
) {
	const location = new URL(pathname, origin);
	let document = syntheticDocument(markup, origin, onClick);
	let waits = 0;
	return {
		get waits() {
			return waits;
		},
		async goto(url) {
			expect(url).toBe(location.href);
		},
		async wait() {
			if (++waits === hydrateAfter) document = syntheticDocument(hydrated);
		},
		evaluate(fn, config) {
			return runInNewContext(`(${fn.toString()})(config)`, {
				config,
				location,
				document,
				URL,
			});
		},
	};
}

const dl = (...fields) =>
	"<dl>" +
	fields
		.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`)
		.join("") +
	"</dl>";
const fixtureShapes = [
	[
		"definition list",
		dl(["Current plan", "Studio"], ["Remaining credits", "24"]),
		{ plan: "Studio" },
		{ balance: 24, unit: "credits" },
	],
	[
		"column headers",
		"<table><thead><tr><th>Plan</th><th>Next invoice</th><th>Current balance</th></tr></thead><tbody><tr><td>Studio</td><td>2026-10-12</td><td>USD 12</td></tr></tbody></table>",
		{ plan: "Studio", renewal_date: "2026-10-12" },
		{ balance: 12, unit: "USD" },
	],
	[
		"card marked current",
		"<article><h2>Studio plan</h2><span>Current</span>" +
			dl(["Spend limit", "USD 45"]) +
			"</article>",
		{ plan: "Studio" },
		{ balance: 45, credit_kind: "spend_limit" },
	],
	[
		"sentence split across siblings",
		"<h2>You are on the <strong>Studio</strong><span> plan</span></h2><div><span>Balance</span><strong>USD 25</strong></div>",
		{ plan: "Studio" },
		{ balance: 25 },
	],
	[
		"hydrated after a price-only loading shell",
		dl(["Plan price", "EUR 5"]) + "<p>Loading</p>",
		{ plan: "Studio" },
		{ balance: 9 },
		{
			hydrateAfter: 2,
			hydrated:
				"<main>" +
				dl(["Your plan", "Studio"], ["Current balance", "EUR 9"]) +
				"</main>",
		},
	],
	[
		"same-origin frame",
		`<iframe srcdoc="${srcdoc(dl(["Current plan", "Studio"], ["Credit balance", "USD 14"]))}"></iframe>`,
		{ plan: "Studio" },
		{ balance: 14 },
	],
	[
		"open shadow root",
		'<article><template shadowrootmode="open">' +
			dl(["Active plan", "Studio"], ["Remaining credits", "16"]) +
			"</template></article>",
		{ plan: "Studio" },
		{ balance: 16 },
	],
	[
		"Polish labels",
		dl(
			["Twój plan", "Studio"],
			["Następna faktura", "2026-10-12"],
			["Saldo", "PLN 23"],
		),
		{ plan: "Studio", renewal_date: "2026-10-12" },
		{ balance: 23, unit: "PLN" },
	],
	[
		"German labels",
		dl(
			["Aktueller Tarif", "Studio"],
			["Nächste Zahlung", "2026-10-12"],
			["Guthaben", "EUR 18"],
		),
		{ plan: "Studio", renewal_date: "2026-10-12" },
		{ balance: 18, unit: "EUR" },
	],
	[
		"usage-based",
		"<h2>Your subscription</h2><h3>Pay as you go</h3>" +
			dl(["Usage this period", "USD 3 of USD 12"]),
		{ plan: "Pay as you go", plan_kind: "usage_based" },
		{ balance: 3, credit_kind: "usage" },
	],
	[
		"free tier",
		"<h2>Your plan</h2><p>Free tier</p>" + dl(["Remaining credits", "5"]),
		{ plan: "Free tier" },
		{ balance: 5 },
	],
	[
		"trial",
		dl(
			["Trial ends", "2026-10-12"],
			["Subscription status", "Trialing"],
			["Remaining credits", "7"],
		),
		{ trial_end_date: "2026-10-12", plan_status: "Trialing" },
		{ balance: 7 },
	],
	[
		"aria labels and test IDs",
		'<p aria-label="Current plan">Studio</p><p data-testid="billing-current-balance-value">USD 28</p>',
		{ plan: "Studio" },
		{ balance: 28 },
	],
	[
		"selected billing period",
		'<a role="tab" aria-selected="false">Monthly</a><a role="tab" aria-selected="true">Annual</a>' +
			dl(["Spend limit", "EUR 8"]),
		{ billing_period: "Annual" },
		{ balance: 8, credit_kind: "spend_limit" },
	],
	[
		"subscription canceled",
		dl(
			["Cancels on", "2026-10-12"],
			["Subscription status", "Canceled"],
			["Remaining credits", "2"],
		),
		{ cancellation_date: "2026-10-12", plan_status: "Canceled" },
		{ balance: 2 },
	],
	[
		"standalone plan badge",
		"<div><strong>Studio plan</strong><span>Current</span></div>" +
			dl(["Remaining credits", "9"]),
		{ plan: "Studio" },
		{ balance: 9 },
	],
	[
		"named plan card with active status",
		'<div data-testid="subscription-card"><h2>Studio</h2><span>Active</span></div>' +
			dl(["Usage this period", "USD 3"]),
		{ plan: "Studio", plan_status: "Active" },
		{ balance: 3 },
	],
];

for (const [name, markup, subscription, credits, options] of fixtureShapes) {
	test(
		name + " yields explicitly labelled fields from both readers",
		async () => {
			for (const [index, command] of commands.entries()) {
				const page = fixture("<main>" + markup + "</main>", options);
				expect(await command.func(page, args)).toMatchObject([
					index === 0 ? subscription : { ...subscription, ...credits },
				]);
				if (options?.hydrateAfter)
					expect(page.waits).toBe(options.hydrateAfter);
			}
		},
	);
}

const negativeShapes = [
	[
		"plan comparison with selected billing period",
		'<h1>Browse our options</h1><button aria-pressed="true">Monthly</button><article><h2>Starter plan</h2><a>Try this one</a></article><article><h2>Studio plan</h2><a>Try this one</a></article>',
	],
	["bare price", dl(["Plan price", "EUR 45"])],
	[
		"marketing copy",
		"<h1>Make work delightful</h1><p>Explore our plans and credits</p><a>Get started</a>",
	],
	[
		"foreign iframe and private/hidden fields",
		'<iframe src="https://elsewhere.example.test/billing"></iframe><div data-secret>' +
			dl(["Current plan", "SYNTHETIC_SECRET_MARKER"]) +
			"</div><div hidden>" +
			dl(["Balance", "EUR 10"]) +
			"</div>",
	],
];

for (const [name, markup] of negativeShapes) {
	test(name + " yields only structural no-data evidence", async () => {
		for (const command of commands) {
			const [row] = await command.func(
				fixture("<main>" + markup + "</main>"),
				args,
			);
			expect(Object.keys(row)).toEqual(["diagnostics"]);
			expect(Object.keys(row.diagnostics).sort()).toEqual([
				"keyword_counts",
				"labels",
				"login_chrome_only",
				"login_form",
				"main_empty",
				"text_length_bucket",
			]);
			expect(
				Object.values(row.diagnostics.keyword_counts).every(Number.isInteger),
			).toBe(true);
			expect(JSON.stringify(row)).not.toContain("SYNTHETIC_SECRET_MARKER");
		}
	});
}

test("diagnostics count visible families once and mark an empty main region", async () => {
	const page = fixture(
		"<p>Billing Subscription renews on invoice day. Sign in</p><p hidden>Plans</p><main></main>",
	);
	const [row] = await commands[0].func(page, args);
	expect(row.diagnostics).toMatchObject({
		keyword_counts: {
			plan: 0,
			subscription: 1,
			renew: 1,
			billing: 1,
			invoice: 1,
			credit: 0,
			usage: 0,
			login: 1,
		},
		main_empty: true,
		text_length_bucket: "short",
		login_form: false,
	});
	expect(page.waits).toBe(6);
});

test("a sign-in cue with a password control is login-required for both readers", async () => {
	for (const command of commands) {
		const page = fixture(
			'<main><p>Please sign in to continue</p><form><input type="password"></form></main>',
		);
		await expect(command.func(page, args)).rejects.toMatchObject({
			code: "AUTH_REQUIRED",
		});
		expect(page.waits).toBe(0);
	}
});

const invoices = definitions.get("vexy-generic/invoices");
const pdf = '<a href="/docs/sample.pdf">Download</a>';
const host = '<a href="/receipts/sample">View receipt</a>';
const table = (headers, cells) =>
	"<table><tr>" +
	headers.map((v) => "<th>" + v + "</th>").join("") +
	"</tr><tr>" +
	cells.map((v) => "<td>" + v + "</td>").join("") +
	"</tr></table>";
const values = "<span>2026-03-07</span><span>EUR 19.90</span>";
const card = "<article>" + values + pdf + "</article>";
const history = "<h2>Invoice history</h2>" + card;
const invoiceShapes = [
	[
		"reordered table",
		table(
			["Download", "Total", "Invoice no.", "Date", "Status"],
			[pdf, "$1,234.50", "ABC/7", "March 7, 2026", "Paid"],
		),
		{ number: "ABC/7", amount: 1234.5, status: "Paid" },
	],
	[
		"Polish header and currency suffix",
		"<h2>Faktury</h2>" +
			table(
				["Kwota", "Działania", "Data wystawienia"],
				["1 234,50 zł", pdf, "7 marca 2026"],
			),
		{ number_missing: true, amount: 1234.5, currency: "PLN" },
	],
	[
		"German payment table",
		"<h2>Zahlungsverlauf</h2>" +
			table(
				["Datum", "Betrag", "Download"],
				["07.03.2026", "EUR 1.234,50", pdf],
			),
		{ amount: 1234.5 },
	],
	[
		"number without amount",
		table(["Rechnungsnummer", "Datum", "Beleg"], ["782", "07.03.2026", host]),
		{ number: "782" },
	],
	["article card", history, { amount: 19.9 }],
	[
		"nested card actions",
		'<h2>Invoice history</h2><div class="invoice-card"><div>' +
			values +
			'</div><div class="invoice-actions">' +
			pdf +
			"</div></div>",
		{ amount: 19.9 },
	],
	[
		"plain div card",
		'<h2>Past invoices</h2><div class="invoice-card">' +
			values +
			pdf +
			"</div>",
		{ amount: 19.9 },
	],
	[
		"definition fields",
		"<h2>Statements</h2>" +
			dl(["Date", "7 March 2026"], ["Amount", "19.90 EUR"], ["Download", pdf]),
		{ amount: 19.9 },
	],
	[
		"ARIA link",
		"<h2>Receipts</h2><ul><li>" +
			values +
			'<a href="/docs/sample.pdf" aria-label="Download receipt"></a></li></ul>',
		{ amount: 19.9 },
	],
	[
		"icon-only title with no URL",
		"<h2>Faktury</h2><article>" +
			values +
			'<button title="Pobierz fakturę"></button></article>',
		{ amount: 19.9, target: "control" },
	],
	[
		"icon button with URL",
		"<h2>Historia płatności</h2><article>" +
			values +
			'<button title="Pobierz fakturę" data-href="/docs/sample.pdf"></button></article>',
		{ amount: 19.9 },
	],
	[
		"ARIA grid",
		'<h2>Billing history</h2><div role="grid"><div role="row"><span role="columnheader">Date</span><span role="columnheader">Total</span><span role="columnheader">View</span></div><div role="row"><span role="cell">2026-03-07</span><span role="cell">€19,90</span><span role="cell">' +
			host +
			"</span></div></div>",
		{ amount: 19.9 },
	],
	[
		"invoice number is the hosted link",
		"<h2>Invoice history</h2><article><time>2026-03-07</time>" +
			'<a href="/invoices/INV-123">INV-123</a></article>',
		{ number: "INV-123", pdf_url: origin + "/invoices/INV-123" },
	],
	[
		"registered hosted receipt",
		"<h2>Payment history</h2><article>" + values + host + "</article>",
		{ pdf_url: origin + "/receipts/sample" },
	],
	[
		"same-origin frame",
		'<iframe srcdoc="' + srcdoc(history) + '"></iframe>',
		{ amount: 19.9 },
	],
	[
		"open shadow root",
		'<billing-list><template shadowrootmode="open">' +
			history +
			"</template></billing-list>",
		{ amount: 19.9 },
	],
	[
		"hydrated list",
		"Loading…",
		{ amount: 19.9 },
		{ hydrateAfter: 2, hydrated: "<main>" + history + "</main>" },
	],
];
for (const [name, markup, expected, options] of invoiceShapes) {
	test("invoice list reads " + name, async () => {
		const page = fixture("<main>" + markup + "</main>", options);
		expect(await invoices.func(page, args)).toMatchObject([
			{ date: "2026-03-07", generic: true, ...expected },
		]);
		if (options) expect(page.waits).toBe(options.hydrateAfter);
	});
}

const rejectedInvoices = [
	[
		"pricing",
		"<h2>Pricing</h2>" +
			table(["Date", "Amount", "Download"], ["2026-03-07", "EUR 12", pdf]),
	],
	[
		"usage",
		"<h2>Usage</h2>" +
			table(["Date", "Amount", "Download"], ["2026-03-07", "EUR 12", pdf]),
	],
	["keys", "<h2>API keys</h2>" + card],
	["projects", "<h2>Projects</h2>" + card],
	[
		"next invoice",
		"<h2>Invoices</h2><article><h3>Next invoice</h3>" +
			values +
			pdf +
			"</article>",
	],
	["bare PDF", "<h2>Invoices</h2>" + pdf],
	[
		"no target",
		"<h2>Invoices</h2><article>" +
			values +
			'<button title="Filter invoices"></button></article>',
	],
	[
		"unlabelled invoice preview",
		"<h2>Invoices</h2><article><p>Next invoice</p>" +
			values +
			pdf +
			"</article>",
	],
	[
		"foreign target",
		"<h2>Invoices</h2><article>" +
			values +
			'<a href="https://elsewhere.example.test/sample.pdf">Download invoice</a></article>',
	],
];
for (const [name, markup] of rejectedInvoices) {
	test(
		"invoice scan rejects " + name + " and emits content-free diagnostics",
		async () => {
			const [row] = await invoices.func(
				fixture("<main>" + markup + "</main>"),
				args,
			);
			expect(Object.keys(row)).toEqual(["diagnostics"]);
			expect(row.diagnostics).toMatchObject({
				keyword_counts: expect.any(Object),
				login_form: false,
				structures: expect.any(Object),
			});
			expect(JSON.stringify(row)).not.toContain("sample.pdf");
		},
	);
}

test("invoice login requires password and sign-in cues when invoice rows are absent", async () => {
	const login = '<form><p>Zaloguj się</p><input type="password"></form>';
	await expect(
		invoices.func(fixture("<h2>Invoices</h2>" + login), args),
	).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
	expect(await invoices.func(fixture(history + login), args)).toMatchObject([
		{ generic: true },
	]);
});

test("invoice tab activation is opt-in, exact, form-safe and limited to one click", async () => {
	const markup =
		'<main><button>Pay now</button><form><button role="tab">Invoices</button></form>' +
		'<div aria-label="Change plan"><button role="tab">Invoices</button></div>' +
		'<button role="tab">Invoices and plans</button><a href="/billing/pay-now">Invoices</a>' +
		'<button role="tab">Statements</button><div><span>Pay now</span><button role="tab">Invoices</button></div>' +
		'<button role="tab" aria-label="Invoices">Pay now</button><a href="#invoice-download" download>Invoices</a>' +
		'<a href="/billing/invoices/export">Invoices</a>' +
		'<button role="tab" aria-labelledby="history-label"></button><span id="history-label">Invoices</span>' +
		'<button role="tab">Receipts</button></main>';
	const labels = [];
	const page = fixture(markup, {
		onClick(element) {
			labels.push(element.getAttribute("aria-labelledby"));
		},
	});
	await invoices.func(page, args);
	expect(labels).toEqual([]);
	await invoices.func(page, { ...args, "follow-tabs": "true" });
	expect(labels).toEqual(["history-label"]);
});

test("the opt-in can activate an in-page billing history link", async () => {
	const links = [];
	const page = fixture(
		'<main><a href="#billing-history">Billing history</a></main>',
		{
			onClick(element) {
				links.push(element.getAttribute("href"));
			},
		},
	);
	await invoices.func(page, { ...args, "follow-tabs": "true" });
	expect(links).toEqual(["#billing-history"]);
});

test("one definition list can hold separate date and receipt pairs", async () => {
	const markup =
		"<h2>Receipts</h2><dl><dt>7 March 2026</dt><dd><span>EUR 19.90</span>" +
		pdf +
		"</dd><dt>8 March 2026</dt><dd><span>EUR 20.00</span>" +
		host +
		"</dd></dl>";
	expect(
		await invoices.func(fixture("<main>" + markup + "</main>"), args),
	).toMatchObject([
		{ date: "2026-03-07", amount: 19.9 },
		{ date: "2026-03-08", amount: 20 },
	]);
});

test("lexicon masks label and heading text and returns only the neighbor shape", async () => {
	const page = fixture(
		"<main><h2>Workspace 7</h2><dl><dt>Plan <em>42</em> mail@example.test</dt>" +
			"<dd>ADJACENT_ONLY_MARKER USD 32</dd><dt>Plan https://private.example/path</dt><dd>VALUE</dd>" +
			"<dt>Plan QWERTYabcdef12345678</dt><dd>VALUE</dd><dt>Plan EUR 1.234,56</dt><dd>VALUE</dd>" +
			"<dt>Plan $12.30</dt><dd>VALUE</dd><dt>Plan 7 marca 2026</dt><dd>VALUE</dd>" +
			"<dt>Plan March 7, 2026</dt><dd>VALUE</dd><dt>Plan 07.03.2026</dt><dd>VALUE</dd>" +
			"<dt>Plan 2026-03-07</dt><dd>VALUE</dd></dl></main>",
	);
	const [{ diagnostics }] = await commands[0].func(page, args);
	expect(diagnostics.labels.map((sample) => sample.label)).toEqual([
		"Plan # <email>",
		"Plan <url>",
		"Plan <token>",
		"Plan <amount>",
		"Plan <date>",
	]);
	expect(diagnostics.labels[0]).toEqual({
		label: "Plan # <email>",
		tag: "dt",
		role: null,
		container: "definition_list",
		heading: null,
		adjacent: {
			length_bucket: "medium",
			word_count: 3,
			has_digit: true,
			has_currency: true,
			date_like: false,
			all_caps: true,
		},
	});
	expect(JSON.stringify(diagnostics)).not.toContain("ADJACENT_ONLY_MARKER");
});

test("each capability samples at most 40 unique matching labels from inline text", async () => {
	const labels = Array.from(
		{ length: 44 },
		(_, i) =>
			"<div><label>Review plan credits invoices " +
			String.fromCharCode(97 + (i % 26)) +
			String.fromCharCode(97 + Math.floor(i / 26)) +
			"</label><p>BLOCK_VALUE_MARKER</p></div>",
	).join("");
	for (const command of [...commands, invoices]) {
		const [{ diagnostics }] = await command.func(
			fixture("<main>" + labels + "</main>"),
			args,
		);
		expect(diagnostics.labels).toHaveLength(40);
		expect(JSON.stringify(diagnostics.labels)).not.toContain(
			"BLOCK_VALUE_MARKER",
		);
	}
});

test("logout is excluded and login cues can be navigation-only", async () => {
	const shell =
		"<nav>Sign out Log out Logout Wyloguj Abmelden <a>Sign in</a></nav>";
	const [row] = await commands[0].func(
		fixture(shell + "<main><p>Nothing here</p></main>"),
		args,
	);
	expect(row.diagnostics.keyword_counts.login).toBe(1);
	expect(row.diagnostics.login_chrome_only).toBe(true);
	const [mixed] = await commands[0].func(
		fixture(shell + "<main><p>Log in for billing access</p></main>"),
		args,
	);
	expect(mixed.diagnostics.login_chrome_only).toBe(false);
});

test("adjacent value text stays private even when it contains a keyword", async () => {
	const page = fixture(
		"<main><section><p>Review plan</p><p><span>Plan PRIVATEVALUE</span></p></section>" +
			"<section><dl><dt>Review plan</dt><dd><span>Plan OTHERPRIVATE</span></dd></dl></section>" +
			"<section><div><span>Inspect plan</span><span>INLINEPRIVATE</span></div></section></main>",
	);
	const [row] = await commands[0].func(page, args);
	expect(row.diagnostics.labels.map(({ label }) => label)).toEqual([
		"Review plan",
		"Inspect plan",
	]);
	expect(JSON.stringify(row)).not.toMatch(
		/PRIVATEVALUE|OTHERPRIVATE|INLINEPRIVATE/,
	);
});

test("lexicon keeps the custom tag and explicit ARIA role", async () => {
	const page = fixture(
		'<main><account-label role="menuitemcheckbox">Review plan</account-label></main>',
	);
	const [{ diagnostics }] = await commands[0].func(page, args);
	expect(diagnostics.labels).toMatchObject([
		{ label: "Review plan", tag: "account-label", role: "menuitemcheckbox" },
	]);
});

test("lexicon masks absolute, bare-domain and relative URL forms", async () => {
	const page = fixture(
		"<main><dl><dt>Plan x.co/a</dt><dd>A</dd>" +
			"<dt>Review plan /billing/acme</dt><dd>B</dd>" +
			"<dt>Plan options tenant/settings</dt><dd>C</dd>" +
			"<dt>New plan mailto:team@local</dt><dd>D</dd></dl></main>",
	);
	const [{ diagnostics }] = await commands[0].func(page, args);
	expect(diagnostics.labels.map(({ label }) => label)).toEqual([
		"Plan <url>",
		"Review plan <url>",
		"Plan options <url>",
		"New plan <url>",
	]);
});

test("credits with only subscription evidence do not return the plan value with samples", async () => {
	const page = fixture(
		"<main><dl><dt>Current plan</dt><dd>PrivateValue</dd></dl></main>",
	);
	const [row] = await commands[1].func(page, args);
	expect(row).toMatchObject({
		subscription_observed: true,
		diagnostics: { labels: expect.any(Array) },
	});
	expect(JSON.stringify(row)).not.toContain("PrivateValue");
});

test("label sampling follows computed display rather than tag defaults", async () => {
	const page = fixture(
		'<main><p>Review plan <span style="display:block">Detached text</span></p></main>',
	);
	const [{ diagnostics }] = await commands[0].func(page, args);
	expect(diagnostics.labels[0].label).toBe("Review plan");
});

test("tab opt-in refuses toggles, wrapped navigation, and localized actions", async () => {
	const unsafe = [
		'<label id="l1">Invoices</label><button role="switch" aria-checked="false" aria-labelledby="l1"></button>',
		'<button role="switch" aria-checked="true" aria-label="Receipts"></button>',
		'<button role="checkbox">Receipts</button>',
		'<button role="checkbox" aria-label="Payment history"></button>',
		'<button aria-pressed="false">Invoices</button>',
		'<button role="menuitem">Invoices</button>',
		'<button aria-haspopup="menu">Invoices</button>',
		'<a href="/billing/invoices"><span role="tab">Invoices</span></a>',
		'<a href="/checkout"><span role="tab">Invoices</span></a>',
		'<a href="https://elsewhere.example.test/portal"><button>Invoices</button></a>',
		'<label for="autopay"><span role="button">Receipts</span></label>',
		'<div onclick="go()"><button role="tab">Invoices</button></div>',
		'<a href="#x" download><span role="button">Invoices</span></a>',
		'<div><span>Opłać teraz</span><button role="tab">Faktury</button></div>',
		'<div aria-label="Doładuj konto"><button role="tab">Faktury</button></div>',
		'<div><span>Tarif ändern</span><button role="tab">Rechnungen</button></div>',
	];
	for (const markup of unsafe) {
		const clicks = [];
		await invoices.func(
			fixture("<main>" + markup + "</main>", {
				onClick(element) {
					clicks.push(element.tag);
				},
			}),
			{ ...args, "follow-tabs": "true" },
		);
		expect(clicks, markup).toEqual([]);
	}
});

test("browser labels match the shared masking corpus", async () => {
	const { cases } = await Bun.file(
		new URL("./fixtures/label-mask-corpus.json", import.meta.url),
	).json();
	for (const [input, expected, field = "label"] of cases) {
		const markup =
			field === "heading"
				? "<h2>" + input + "</h2><p>Plan options</p>"
				: "<dl><dt>" + input + "</dt></dl>";
		const [{ diagnostics }] = await commands[0].func(
			fixture("<main>" + markup + "</main>"),
			args,
		);
		if (field === "heading") {
			expect(
				diagnostics.labels.find(({ label }) => label === "Plan options")
					?.heading,
				input,
			).toBe(expected);
		} else {
			expect(
				diagnostics.labels.map(({ label }) => label),
				input,
			).toEqual([expected]);
		}
	}
});

test("lexicon omits table payloads, paired values, colon suffixes and unrelated headings", async () => {
	const page = fixture(
		"<main><h2>Example Person workspace</h2>" +
			"<table><tr><th>Description</th><td>Invoice for ACME Corp, project Falcon</td></tr>" +
			"<tr><td>Payment from Example Person</td></tr></table>" +
			"<section><div><span>Company</span> <span>Acme Billing Services Ltd</span></div></section>" +
			"<section><div><div>Company</div><div>Invented Billing Studio</div></div></section>" +
			"<section><div><span>Example Person</span><span>Billing contact</span></div></section>" +
			"<p>Billing contact: Example Person, Acme Sp. z o.o.</p>" +
			"<p><strong>Billing contact:</strong> Example Person, Example Sp. z o.o.</p></main>",
	);
	for (const command of [commands[0], invoices]) {
		const [{ diagnostics }] = await command.func(page, args);
		expect(diagnostics.labels.map(({ label }) => label)).toContain(
			"Billing contact",
		);
		expect(JSON.stringify(diagnostics.labels)).not.toMatch(
			/Example Person|ACME Corp|project Falcon|Acme Billing|Invented Billing Studio|Sp\. z o\.o\./,
		);
	}
});

test("headings do not suppress a populated sibling or a grid of labels", async () => {
	const page =
		"<main><h1>Billing</h1><div><p>Usage limit reached</p><p>Credit packs</p>" +
		"<p>Invoices are sent monthly</p><p>Plan details</p></div></main>";
	for (const [command, label] of [
		[commands[0], "Plan details"],
		[commands[1], "Credit packs"],
		[invoices, "Invoices are sent monthly"],
	]) {
		const [{ diagnostics }] = await command.func(fixture(page), args);
		expect(diagnostics.labels.map((sample) => sample.label)).toContain(label);
	}
	const [{ diagnostics }] = await invoices.func(
		fixture(
			'<main><h2>Billing history</h2><div class="grid">' +
				"<div><span>Created</span><span>Price</span><span>Receipt download</span></div></div></main>",
		),
		args,
	);
	expect(diagnostics.labels.map(({ label }) => label)).toContain(
		"Receipt download",
	);
});

test("the governing invoice heading and document fields survive unrelated headings and usage cells", async () => {
	const ordinary = table(
		["Date", "Amount", "Download"],
		["2026-03-07", "USD 20.00", pdf],
	);
	const shapes = ["Usage", "Next invoice", "Upcoming invoice", "API keys"].map(
		(heading) =>
			"<h2>" + heading + "</h2><p>Details</p><h2>Invoices</h2>" + ordinary,
	);
	shapes.push(
		"<h2>Invoices</h2>" +
			table(
				["Date", "Amount", "Description", "Download"],
				["2026-03-07", "$20.00", "Usage charges for March", pdf],
			),
		"<h2>Invoices</h2>" +
			table(
				["Date", "Amount", "Usage", "Download"],
				["2026-03-07", "$20.00", "Tokens", pdf],
			),
	);
	for (const markup of shapes) {
		expect(
			await invoices.func(fixture("<main>" + markup + "</main>"), args),
			markup,
		).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	}
});

test("previews, subscription cards, payment methods, usage and future invoices stay out", async () => {
	const values = "<span>2026-03-07</span> <span>$20.00</span>";
	const soon = '<a href="/billing/invoices/upcoming">View invoice</a>';
	const shapes = [
		"<li>Your next invoice " + values + soon + "</li>",
		"<article>Estimated charges this month " +
			values +
			'<a href="/invoices/INV-12">View invoice</a></article>',
		"<h2>Invoices</h2><article><p>Your next invoice</p>" +
			values +
			'<a href="/invoices/INV-12">View</a></article>',
		"<h2>Invoices</h2><article>Estimated next bill " +
			values +
			"<button>View</button></article>",
		"<h2>Invoices</h2><p>No invoices yet</p><h2>Active subscriptions</h2><li>" +
			values +
			"<button>View details</button></li>",
		"<h2>Receipts</h2><h2>Payment methods</h2><li>Card ending 4242 " +
			values +
			"<button>Open</button></li>",
		"<h2>Daily usage</h2>" +
			table(
				["Date", "Amount", "PDF"],
				["2026-03-07", "USD 20.00", '<a href="/billing/export.pdf">PDF</a>'],
			),
		"<h2>Cost breakdown</h2>" +
			table(
				["Date", "Amount", "PDF"],
				["2026-03-07", "USD 20.00", "<button>Download PDF</button>"],
			),
		"<h2>Invoices</h2><li>" + values + soon + "</li>",
		"<li>" + values + "<button>Download PDF</button></li>",
		"<h2>Invoices</h2><li>Nadchodząca faktura " + values + host + "</li>",
		"<h2>Rechnungen</h2><li>Die nächste Rechnung " + values + host + "</li>",
		"<h2>Invoices</h2>" +
			table(["Date", "Amount", "PDF"], ["2099-04-01", "USD 20.00", pdf]),
	];
	for (const markup of shapes) {
		expect(
			await invoices.func(fixture("<main>" + markup + "</main>"), args),
			markup,
		).toEqual([{ diagnostics: expect.any(Object) }]);
	}
});

test("invoice columns accept alternate headings and never use action captions as numbers", async () => {
	const shapes = [
		table(
			["Created", "Description", "Price", "Receipt"],
			["2026-03-07", "Sample", "$20.00", pdf],
		),
		table(["Date", "Amount (USD)", "PDF"], ["2026-03-07", "20.00", pdf]),
		table(
			["Billing date", "Total due incl. VAT", "PDF"],
			["2026-03-07", "USD 20.00", pdf],
		),
		table(["Date", "Amount", "Invoice"], ["2026-03-07", "$20.00", pdf]),
		table(
			["Date", "Amount", "Receipt"],
			["2026-03-07", "$20.00", '<a href="/receipts/view">View</a>'],
		),
		table(
			["Next renewal", "Other day", "Gross", "PDF"],
			["2026-04-04", "2026-03-07", "$20.00", pdf],
		),
	];
	for (const shape of shapes) {
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
			shape,
		).toMatchObject([{ date: "2026-03-07", amount: 20, number_missing: true }]);
	}
	expect(
		await invoices.func(
			fixture(
				"<main><h2>Invoices</h2>" +
					table(["Date", "Invoice"], ["2026-03-07", pdf]) +
					"</main>",
			),
			args,
		),
	).toEqual([{ diagnostics: expect.any(Object) }]);
});

test("plain div rows and whole-row links keep dates and amounts local", async () => {
	const divRow = (date, amount, file) =>
		'<div class="row"><div>' +
		date +
		"</div><div>" +
		amount +
		'</div><div><a href="/docs/' +
		file +
		'.pdf">Download</a></div></div>';
	const cases = [
		[
			divRow("2026-03-07", "$20.00", "one"),
			[{ date: "2026-03-07", amount: 20 }],
		],
		[
			'<ul><li><a href="/invoices/INV-9"><span>2026-03-07</span><span>$20.00</span></a></li></ul>',
			[{ date: "2026-03-07", amount: 20 }],
		],
		[
			divRow("2026-03-07", "$20.00", "one") +
				divRow("2026-03-08", "$30.00", "two"),
			[
				{ date: "2026-03-07", amount: 20 },
				{ date: "2026-03-08", amount: 30 },
			],
		],
		[
			"<div><div><span>2026-03-07</span><span>$20.00</span></div><div><span>2026-03-08</span>" +
				'<div><a href="/docs/three.pdf">Download</a></div></div></div>',
			[{ diagnostics: expect.any(Object) }],
		],
	];
	for (const [markup, expected] of cases) {
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + markup + "</main>"),
				args,
			),
			markup,
		).toMatchObject(expected);
	}
});

for (const [guard, markup] of [
	["label ancestor", '<label for="autopay"><button>Receipts</button></label>'],
	[
		"summary ancestor",
		"<details><summary><button>Invoices</button></summary></details>",
	],
	[
		"formaction attribute",
		'<button role="tab" formaction="/pay">Invoices</button>',
	],
]) {
	test("tab opt-in refuses " + guard, async () => {
		const clicks = [];
		await invoices.func(
			fixture("<main>" + markup + "</main>", {
				onClick(element) {
					clicks.push(element.tag);
				},
			}),
			{ ...args, "follow-tabs": "true" },
		);
		expect(clicks).toEqual([]);
	});
}

test("lexicon keeps adjacent native and ARIA invoice column headers", async () => {
	const title = ["Invoice date", "Invoice number", "Receipt download"];
	const shapes = [
		"<table><tr>" +
			title.map((label) => "<th>" + label + "</th>").join("") +
			"</tr></table>",
		'<div role="grid"><div role="row">' +
			title
				.map((label) => '<span role="columnheader">' + label + "</span>")
				.join("") +
			"</div></div>",
	];
	for (const shape of shapes) {
		const [{ diagnostics }] = await invoices.func(
			fixture("<main>" + shape + "</main>"),
			args,
		);
		expect(diagnostics.labels.map(({ label }) => label)).toEqual(title);
	}
});

test("lexicon removes prose details from paragraphs and headings", async () => {
	const page = fixture(
		"<main><h2>Example Person billing workspace</h2>" +
			"<p>Billing contact - Example Person</p><p>Invoice for ACME Corp, project Falcon</p></main>",
	);
	const [{ diagnostics }] = await invoices.func(page, args);
	expect(diagnostics.labels.map(({ label }) => label)).toContain(
		"Billing contact",
	);
	expect(JSON.stringify(diagnostics.labels)).not.toMatch(
		/Example Person|ACME Corp|project Falcon/,
	);
});

test("invoice context uses region labels and the last page path segment", async () => {
	const datedPDF = table(
		["Date", "Amount", "PDF"],
		["2026-03-07", "USD 20.00", '<a href="/billing/export.pdf">PDF</a>'],
	);
	await expect(
		invoices.func(
			fixture("<main>" + datedPDF + "</main>", { pathname: "/settings/usage" }),
			{ ...args, url: origin + "/settings/usage" },
		),
	).resolves.toEqual([{ diagnostics: expect.any(Object) }]);
	await expect(
		invoices.func(
			fixture(
				'<main><section role="region" aria-label="Usage">' +
					datedPDF +
					"</section></main>",
			),
			args,
		),
	).resolves.toEqual([{ diagnostics: expect.any(Object) }]);
	const labelledHistory =
		'<main><section aria-label="Billing history"><article>' +
		'<span>2026-03-07</span><span>USD 20.00</span><button aria-label="Download"></button></article></section></main>';
	await expect(
		invoices.func(fixture(labelledHistory), args),
	).resolves.toMatchObject([
		{ date: "2026-03-07", amount: 20, target: "control" },
	]);
});

test.each([
	"Total (incl. VAT)",
	"Amount (incl. VAT)",
	"Amount (incl. tax)",
	"Amount incl. tax",
	"Total incl. tax",
	"Total (VAT included)",
	"Price incl. tax",
	"Kwota (z VAT)",
	"Total including VAT",
	"Gesamtbetrag (inkl. MwSt.)",
	"Total (tax included)",
	"Amount with tax",
	"Total (incl. 23% VAT)",
	"Total incl. 20% VAT",
	"Total (VAT incl.)",
	"Price (tax incl.)",
	"Total inc. VAT",
	"Total (inc VAT)",
	"Amount (tax inclusive)",
	"Gesamtbetrag (inkl. 19% MwSt.)",
	"Total (VAT inc.)",
	"Total (inc. GST)",
	"Gesamtbetrag (inkl. USt.)",
])("invoice amounts accept the tax-inclusive heading %s", async (heading) => {
	const shape = table(
		["Date", heading, "PDF"],
		["2026-03-07", "USD 20.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
});

test.each([
	"Tax (VAT incl.)",
	"Total (excl. VAT)",
	"Total excl. tax",
	"Sales tax incl.",
	"Amount of VAT incl.",
	"Sales tax inclusive",
	"Of which VAT incl.",
	"Value added tax incl.",
	"Total VAT included",
	"Total (VAT excl.)",
	"VAT included",
	"Tax inclusive",
	"Price incl. VAT per unit",
	"Usage (VAT incl.)",
])("invoice amounts reject the partial heading %s", async (heading) => {
	const shape = table(
		["Date", heading, "PDF"],
		["2026-03-07", "USD 20.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toEqual([{ diagnostics: expect.any(Object) }]);
});

test("a tax-inclusive total takes priority over an unlabelled subtotal", async () => {
	const shape = table(
		["Date", "Subtotal", "Gesamtbetrag (inkl. MwSt.)", "PDF"],
		["2026-03-07", "USD 4.00", "USD 20.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
});

test("invoice amounts prefer gross headings and skip tax and other partial amounts", async () => {
	const excluded = [
		"Tax",
		"VAT",
		"Net",
		"Netto",
		"Balance",
		"Credit",
		"Discount",
	];
	const subtotal = excluded.map(() => "USD 4.00");
	for (const heading of [
		"Gross",
		"Brutto",
		"Total gross",
		"Unlabelled total",
	]) {
		const shape = table(
			["Date", ...excluded, heading, "PDF"],
			["2026-03-07", ...subtotal, "USD 20.00", pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
			heading,
		).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	}
});

test("a next payment attempt in an invoice status does not hide the invoice", async () => {
	const shape = table(
		["Date", "Amount", "Status", "PDF"],
		[
			"2026-03-07",
			"USD 20.00",
			"Open, next payment attempt on 2026-03-10",
			pdf,
		],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
});

test("lexicon prose drops unrecognized words before and after the keyword", async () => {
	const cases = [
		[
			"<p>Billing contact Example Person</p>",
			"Billing contact",
			/Example|Person/,
		],
		["<p>Acme Billing contact</p>", "Billing contact", /Acme/],
		[
			"<h2>Billing workspace Example Person</h2><p>Invoice date</p>",
			"Billing workspace",
			/Example|Person/,
		],
		[
			"<p><span>Billing contact Example Person</span></p>",
			"Billing contact",
			/Example|Person/,
		],
		[
			"<h2><strong>Billing workspace Example Person</strong></h2><p>Invoice date</p>",
			"Billing workspace",
			/Example|Person/,
		],
		["<p>Billing-Kowalski</p>", null, /Kowalski/],
	];
	for (const [markup, expected, privateWord] of cases) {
		const [{ diagnostics }] = await invoices.func(
			fixture("<main>" + markup + "</main>"),
			args,
		);
		const labels = diagnostics.labels.map(({ label }) => label);
		if (expected) expect(labels).toContain(expected);
		else expect(labels).toEqual([]);
		expect(JSON.stringify(diagnostics.labels)).not.toMatch(privateWord);
	}
});

test.each(["readonly", "disabled"])(
	"invoice login ignores a %s password display",
	async (attribute) => {
		const page = fixture(
			`<nav>Sign in</nav><main><input type="password" ${attribute}></main>`,
		);
		const [row] = await invoices.func(page, args);
		expect(row.diagnostics.login_form).toBe(false);
	},
);

test.each(["invoices", "credits"])(
	"%s ignores signed-in password changes",
	async (name) => {
		const heading =
			name === "invoices" ? "Sign-in and security" : "Login history";
		const page =
			fixture(`<nav><a href="/exit">Sign out</a></nav><main><h2>${heading}</h2>
    <form action="/account/password"><input type="password"><button>Update password</button></form></main>`);
		const [row] = await definitions
			.get("vexy-generic/" + name)
			.func(page, args);
		expect(row.diagnostics.login_form).toBe(false);
	},
);

test.each([
	[
		"credits",
		'<p>Please sign in to continue</p><form><input type="password" readonly></form>',
	],
	[
		"subscriptions",
		'<form><h3>Log in</h3><input type="password" disabled></form>',
	],
	["invoices", '<form><p>Sign in</p><input type="password" readonly></form>'],
	[
		"credits",
		'<button>Sign out</button><form action="/signin"><input type="password" disabled></form>',
	],
])("%s recognizes inline login with a masked field", async (name, markup) => {
	await expect(
		definitions.get("vexy-generic/" + name).func(fixture(markup), args),
	).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
});

test.each(["invoices", "credits"])(
	"%s ignores password-change advice that mentions signing in",
	async (name) => {
		const page =
			fixture(`<nav><a href="/exit">Sign out</a></nav><main><form action="/account/password">
    <p>Sign in to all your devices again after the change.</p><input type="password"><button>Update password</button></form></main>`);
		const [row] = await definitions
			.get("vexy-generic/" + name)
			.func(page, args);
		expect(row.diagnostics.login_form).toBe(false);
	},
);

test.each([
	["<ul><li>Billing contact Example Person</li></ul>", "Billing contact"],
	["<div>Invoice for ACME Corp, project Falcon</div>", "Invoice"],
	["<span>Invoices for Example Person</span>", "Invoices"],
	["<div><span>Billing owner Example Person</span></div>", "Billing"],
])(
	"lexicon keeps only a short phrase from list and inline prose %s",
	async (markup, expected) => {
		const [{ diagnostics }] = await invoices.func(
			fixture("<main>" + markup + "</main>"),
			args,
		);
		expect(diagnostics.labels.map(({ label }) => label)).toContain(expected);
		expect(JSON.stringify(diagnostics.labels)).not.toMatch(
			/Example|Person|ACME|Corp|Falcon|owner/,
		);
	},
);

test.each([
	[
		"a row label",
		"<h2>Invoices</h2><table><tr><th>Date</th><th>Amount</th><th>PDF</th></tr>" +
			'<tr aria-label="Pro subscription renewal"><td>2026-03-07</td><td>USD 20.00</td><td>' +
			pdf +
			"</td></tr></table>",
	],
	[
		"a row that is itself a labelled region",
		"<h2>Invoices</h2><table><tr><th>Date</th><th>Amount</th><th>PDF</th></tr>" +
			'<tr role="region" aria-label="Upcoming invoice preview"><td>2026-03-07</td><td>USD 20.00</td><td>' +
			pdf +
			"</td></tr></table>",
	],
	[
		"a wrapper label",
		'<h2>Invoices</h2><div aria-label="Usage and billing">' +
			table(["Date", "Amount", "PDF"], ["2026-03-07", "USD 20.00", pdf]) +
			"</div>",
	],
])("invoice context keeps the nearer heading over %s", async (_, markup) => {
	expect(
		await invoices.func(fixture("<main>" + markup + "</main>"), args),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
});

test("an undelimited tax-first qualifier does not make a tax column the explicit total", async () => {
	const shape = table(
		["Date", "Total VAT incl.", "Amount paid", "PDF"],
		["2026-03-07", "USD 4.00", "USD 20.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	const sales = table(
		["Date", "Sales tax incl.", "Charged", "PDF"],
		["2026-03-07", "USD 3.33", "USD 20.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + sales + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
});

test("a delimited MwSt qualifier makes the gross column outrank a subtotal", async () => {
	const shape = table(
		["Date", "Subtotal", "Betrag (MwSt. incl.)", "PDF"],
		["2026-03-07", "USD 4.00", "USD 20.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
});

test.each([
	[
		["Amount (tax)", "Total"],
		["USD 4.00", "USD 20.00"],
		{ amount: 20, currency: "USD" },
	],
	[
		["Total (VAT)", "Gross"],
		["USD 4.00", "USD 20.00"],
		{ amount: 20, currency: "USD" },
	],
	[["Amount (EUR)"], ["19.90"], { amount: 19.9, currency: "EUR" }],
])(
	"a parenthesized heading word is a currency only when it is a currency code %p",
	async (headings, cells, expected) => {
		const shape = table(
			["Date", ...headings, "PDF"],
			["2026-03-07", ...cells, pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toMatchObject([{ date: "2026-03-07", ...expected }]);
	},
);

const partialHeadings = [
	"Taxes",
	"Sales taxes",
	"Discounts",
	"Credits applied",
	"Fees",
	"Service fee",
	"Refund",
	"Refunds",
	"Subtotal",
	"GST",
	"USt.",
	"Steuer",
	"Steuerbetrag",
	"Umsatzsteuer",
	"Nettobetrag",
	"MwSt.",
	"davon MwSt.",
	"Betrag (zzgl. MwSt.)",
	"Summe ohne MwSt.",
	"Betrag exkl. MwSt.",
	"Rabatt",
	"Gebühren",
	"Erstattung",
	"Gutschrift",
	"Zwischensumme",
	"Podatek",
	"Rabat",
	"Zwrot",
	"Opłata",
	"Suma częściowa",
];
test.each(partialHeadings)(
	"a lone partial amount heading %s is never the invoice amount",
	async (heading) => {
		const shape = table(
			["Date", heading, "PDF"],
			["2026-03-07", "USD 3.33", pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toEqual([{ diagnostics: expect.any(Object) }]);
	},
);

test.each(partialHeadings)(
	"an unlisted paid column outranks the partial heading %s",
	async (heading) => {
		const shape = table(
			["Date", heading, "Paid", "PDF"],
			["2026-03-07", "USD 3.33", "USD 20.00", pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	},
);

test.each([
	"Total (incl. VAT 23%)",
	"Total incl. VAT (23%)",
	"Total incl. VAT 21%",
	"Total incl. VAT (20%)",
	"Total (VAT 23% incl.)",
	"Total incl.VAT",
	"Total (incl.VAT)",
	"Total incl. tax:",
	"Total (inclusive of VAT)",
	"Total (VAT-inclusive)",
	"Tax-inclusive total",
	"VAT-inclusive amount",
	"Kwota brutto (w tym VAT)",
	"Kwota (z 23% VAT)",
])("invoice amounts accept the gross variant %s", async (heading) => {
	const shape = table(
		["Date", heading, "PDF"],
		["2026-03-07", "USD 20.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
});

test.each([
	"Tax (incl. VAT 23%)",
	"VAT 23%",
	"Total (excl. VAT 23%)",
	"Tax-inclusive",
	"Total excl.VAT",
	"Usage (VAT-inclusive)",
])("invoice amounts still reject the partial variant %s", async (heading) => {
	const shape = table(
		["Date", heading, "PDF"],
		["2026-03-07", "USD 20.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toEqual([{ diagnostics: expect.any(Object) }]);
});

test.each([
	[
		["Price (inc. VAT)", "Qty", "Total (inc. VAT)"],
		["USD 5.00", "4", "USD 20.00"],
	],
	[
		["Price", "Amount paid"],
		["USD 5.00", "USD 20.00"],
	],
	[
		["Cost", "Gross"],
		["USD 5.00", "USD 20.00"],
	],
	[
		["Amount", "Amount paid"],
		["USD 5.00", "USD 20.00"],
	],
	[
		["Betrag", "Gesamtbetrag"],
		["EUR 5.00", "EUR 20.00"],
	],
])(
	"a paid or gross total outranks an earlier unit price %p",
	async (headings, cells) => {
		const shape = table(
			["Date", ...headings, "PDF"],
			["2026-03-07", ...cells, pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	},
);

test.each([
	"Total (incl. taxes)",
	"Total (taxes included)",
	"Total incl. HST",
	"Gesamtbetrag (inkl. Steuer)",
	"Betrag inkl. Mehrwertsteuer",
	"Kwota (z podatkiem VAT)",
	"Kwota (w tym podatek)",
])(
	"an inclusive qualifier accepts every excluded tax noun %s",
	async (heading) => {
		const shape = table(
			["Date", heading, "PDF"],
			["2026-03-07", "USD 20.00", pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	},
);

test("a zero paid amount does not hide the invoice total", async () => {
	const shape = table(
		["Date", "Total", "Amount paid", "PDF"],
		["2026-03-07", "USD 20.00", "USD 0.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	const free = table(["Date", "Total", "PDF"], ["2026-03-07", "USD 0.00", pdf]);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + free + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 0 }]);
});

test.each([
	[
		["Total", "Price"],
		["USD 0.00", "USD 20.00"],
	],
	[
		["Gross", "Cost"],
		["USD 0.00", "USD 20.00"],
	],
	[
		["Total", "Amount"],
		["USD 0.00", "USD 20.00"],
	],
	[
		["Total", "Charge"],
		["USD 0.00", "USD 20.00"],
	],
	[
		["Gesamtbetrag", "Betrag"],
		["EUR 0.00", "EUR 20.00"],
	],
])(
	"a zero total or gross stands against a later labelled amount %p",
	async (headings, cells) => {
		const shape = table(
			["Date", ...headings, "PDF"],
			["2026-03-07", ...cells, pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toMatchObject([{ date: "2026-03-07", amount: 0 }]);
	},
);

test.each([
	[
		["Amount due", "Amount"],
		["USD 0.00", "USD 20.00"],
	],
	[
		["Total due", "Total"],
		["USD 0.00", "USD 20.00"],
	],
])(
	"a zero due amount on a paid invoice does not hide its total %p",
	async (headings, cells) => {
		const shape = table(
			["Date", ...headings, "PDF"],
			["2026-03-07", ...cells, pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	},
);

test.each([
	[
		["Amount due", "Price"],
		["USD 0.00", "USD 5.00"],
	],
	[
		["Total due", "Unit price", "Price"],
		["USD 0.00", "USD 7.00", "USD 5.00"],
	],
	[
		["Amount paid", "Cost"],
		["USD 0.00", "USD 5.00"],
	],
	[
		["Price", "Amount due"],
		["USD 5.00", "USD 0.00"],
	],
])(
	"a zero settlement amount never falls through to a unit price or cost %p",
	async (headings, cells) => {
		const shape = table(
			["Date", ...headings, "PDF"],
			["2026-03-07", ...cells, pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toMatchObject([{ date: "2026-03-07", amount: 0 }]);
	},
);

test.each([
	[
		["Amount paid", "Price", "Total"],
		["USD 0.00", "USD 5.00", "USD 20.00"],
	],
	[
		["Total due", "Cost", "Amount"],
		["USD 0.00", "USD 5.00", "USD 20.00"],
	],
	[
		["Amount paid", "Price", "Gross"],
		["USD 0.00", "USD 5.00", "USD 20.00"],
	],
])(
	"a zero settlement amount falls through to a total, not to the price beside it %p",
	async (headings, cells) => {
		const shape = table(
			["Date", ...headings, "PDF"],
			["2026-03-07", ...cells, pdf],
		);
		expect(
			await invoices.func(
				fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
				args,
			),
		).toMatchObject([{ date: "2026-03-07", amount: 20 }]);
	},
);

test("a price alone, with no settlement amount, is still read", async () => {
	const shape = table(
		["Date", "Price", "PDF"],
		["2026-03-07", "USD 5.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 5 }]);
});

test("a sole zero paid amount is still read as 0", async () => {
	const shape = table(
		["Date", "Amount paid", "PDF"],
		["2026-03-07", "USD 0.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 0 }]);
});

test("a zero explicit total is not replaced by an unlabelled price", async () => {
	const shape = table(
		["Date", "Total", "List price (USD)", "PDF"],
		["2026-03-07", "USD 0.00", "9.00", pdf],
	);
	expect(
		await invoices.func(
			fixture("<main><h2>Invoices</h2>" + shape + "</main>"),
			args,
		),
	).toMatchObject([{ date: "2026-03-07", amount: 0 }]);
});

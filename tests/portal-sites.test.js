// this_file: tests/portal-sites.test.js
// Site table validity and the generic billing paths added for it
// (Stripe customer portal, vendor download links). Synthetic data only.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { definitions } from "./opencli-fixture.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { EVIDENCE, MECHANISMS, PORTAL_SITES, SITE_FIELDS, portalConfig } =
	await import("../lib/portal-sites.js");
const {
	classifyBillingLink,
	genericBillingCommands,
	isStripePortalSession,
	whmcsPdfLink,
} = await import("../lib/generic-billing.js");
for (const site of Object.keys(PORTAL_SITES)) await import(`../${site}.js`);

test("every portal site has a valid, read-only configuration and a root file", () => {
	for (const [site, entry] of Object.entries(PORTAL_SITES)) {
		expect(site).toMatch(/^vexy-[a-z0-9]+(?:-[a-z0-9]+)*$/);
		for (const field of Object.keys(entry))
			expect(SITE_FIELDS.has(field)).toBe(true);
		const start = new URL(entry.startUrl);
		expect(start.protocol).toBe("https:");
		expect(entry.allowedHosts).toContain(start.hostname);
		expect(entry.catalog).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
		expect(MECHANISMS.has(entry.mechanism)).toBe(true);
		expect(EVIDENCE.has(entry.evidence)).toBe(true);
		for (const host of entry.loginHosts)
			expect(entry.allowedHosts).not.toContain(host);
		const file = join(root, `${site}.js`);
		expect(existsSync(file)).toBe(true);
		expect(readFileSync(file, "utf8")).toMatch(new RegExp(`portalConfig\\(["']${site}["']\\)`));
		for (const name of ["invoices", "invoice-pdf", "credits"]) {
			const command = definitions.get(`${site}/${name}`);
			expect(command?.access).toBe("read");
			expect(command?.navigateBefore).toBe(start.href);
		}
	}
});

test("a portal site name is unique among adapter files", () => {
	const files = readdirSync(root)
		.filter((name) => /^vexy-.*\.js$/.test(name))
		.map((name) => name.slice(0, -3));
	expect(new Set(files).size).toBe(files.length);
	for (const site of Object.keys(PORTAL_SITES)) expect(files).toContain(site);
	expect(() => portalConfig("vexy-nope")).toThrow("Unknown portal site");
});

test("Stripe portal session links are recognised, sign-in links are not", () => {
	expect(
		isStripePortalSession("https://billing.stripe.com/p/session/live_abc123"),
	).toBe(true);
	expect(
		isStripePortalSession("https://billing.stripe.com/p/login/abc123"),
	).toBe(false);
	expect(
		isStripePortalSession("http://billing.stripe.com/p/session/live_abc123"),
	).toBe(false);
	expect(
		isStripePortalSession("https://evil.example/p/session/live_abc123"),
	).toBe(false);
	expect(isStripePortalSession("not a url")).toBe(false);
});

test("vendor download links classify only when declared and never for terms documents", () => {
	const hosts = ["portal.example.test"];
	const patterns = [/^\/dl\.php\?type=i&id=\d+$/];
	expect(
		classifyBillingLink(
			"https://portal.example.test/dl.php?type=i&id=42",
			hosts,
			undefined,
			patterns,
		),
	).toEqual({
		url: "https://portal.example.test/dl.php?type=i&id=42",
		kind: "pdf",
	});
	expect(
		classifyBillingLink(
			"https://portal.example.test/dl.php?type=i&id=42",
			hosts,
		),
	).toBeNull();
	expect(
		classifyBillingLink(
			"https://other.example.test/dl.php?type=i&id=42",
			hosts,
			undefined,
			patterns,
		),
	).toBeNull();
	expect(
		classifyBillingLink(
			"https://portal.example.test/terms/invoice",
			hosts,
			undefined,
			[/invoice/],
		),
	).toBeNull();
});

// A page whose in-browser reads are answered by function name.
function fakePage(pages, startUrl, redirects = {}) {
	let current = new URL(startUrl);
	const visited = [];
	return {
		visited,
		async evaluate(fn) {
			const state = pages[current.href] ?? { links: [] };
			if (fn.name === "readLogin") {
				return {
					origin: current.origin,
					host: current.hostname,
					path: current.pathname,
					loggedOut: Boolean(state.loggedOut),
				};
			}
			if (fn.name === "readBillingLinks") return state.links;
			if (fn.name === "textFollowingLabel") return null;
			throw new Error(`unexpected browser read ${fn.name}`);
		},
		async goto(target) {
			visited.push(target);
			current = new URL(redirects[target] ?? target);
		},
		async wait() {},
	};
}

const config = {
	site: "vexy-test",
	startUrl: "https://app.example.test/billing",
	allowedHosts: ["app.example.test"],
	loginHosts: [],
	stripePortal: true,
};
const portal = "https://billing.stripe.com/p/session/live_test1";
// A Stripe portal history row shows date, amount and status, but no invoice number.
const invoiceRow = {
	href: "https://invoice.stripe.com/i/acct_1/live_inv1",
	text: "12 Jan 2099\n$20.00\nPaid",
	cells: ["12 Jan 2099", "$20.00", "Paid"],
};

test("a dashboard without invoice links follows its Stripe portal session link", async () => {
	const page = fakePage(
		{
			[config.startUrl]: {
				links: [
					{ href: portal, text: "Manage billing", cells: ["Manage billing"] },
				],
			},
			[portal]: { links: [invoiceRow] },
		},
		config.startUrl,
	);
	const [list] = genericBillingCommands(config);
	const rows = await list.func(page);
	expect(page.visited).toEqual([portal]);
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({
		date: "2099-01-12",
		amount: 20,
		currency: "USD",
	});
	expect(rows[0].number).toBeUndefined();
	expect(rows[0].pdf_url).toBe(
		"https://pay.stripe.com/invoice/acct_1/live_inv1/pdf?s=ap",
	);
});

test("a Stripe sign-in link is never followed and the list stays empty", async () => {
	const page = fakePage(
		{
			[config.startUrl]: {
				links: [
					{
						href: "https://billing.stripe.com/p/login/xyz",
						text: "Billing",
						cells: [],
					},
				],
			},
		},
		config.startUrl,
	);
	const [list] = genericBillingCommands(config);
	await expect(list.func(page)).rejects.toMatchObject({ code: "EMPTY_RESULT" });
	expect(page.visited).toEqual([]);
});

test("without stripePortal the portal link is ignored", async () => {
	const page = fakePage(
		{
			[config.startUrl]: {
				links: [{ href: portal, text: "Manage billing", cells: [] }],
			},
		},
		config.startUrl,
	);
	const [list] = genericBillingCommands({ ...config, stripePortal: false });
	await expect(list.func(page)).rejects.toMatchObject({ code: "EMPTY_RESULT" });
	expect(page.visited).toEqual([]);
});

test("a signed-out dashboard raises auth-required before any portal step", async () => {
	const page = fakePage(
		{ [config.startUrl]: { loggedOut: true, links: [] } },
		config.startUrl,
	);
	const [list] = genericBillingCommands(config);
	await expect(list.func(page)).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
	});
});

test("a portal page that redirects to a third host is refused", async () => {
	const page = fakePage(
		{
			[config.startUrl]: {
				links: [{ href: portal, text: "Manage billing", cells: [] }],
			},
		},
		config.startUrl,
		{ [portal]: "https://elsewhere.example.test/landing" },
	);
	const [list] = genericBillingCommands(config);
	await expect(list.func(page)).rejects.toMatchObject({ code: "COMMAND_EXEC" });
});

test("invoice links on the dashboard itself stop the portal step", async () => {
	const page = fakePage(
		{
			[config.startUrl]: {
				links: [
					invoiceRow,
					{ href: portal, text: "Manage billing", cells: [] },
				],
			},
		},
		config.startUrl,
	);
	const [list] = genericBillingCommands(config);
	expect(await list.func(page)).toHaveLength(1);
	expect(page.visited).toEqual([]);
});

test("every declared pdfLinks pattern rejects list and settings pages", () => {
	const pages = [
		"/invoices",
		"/invoice-settings",
		"/receipts",
		"/receipts/",
		"/billing/invoices?page=2",
		"/settings/receipt-preferences",
		"/clientarea.php?action=invoices",
		"/viewinvoice.php?id=7",
		"/my-account/orders/",
		"/wp-admin/admin-ajax.php?action=generate_wpo_wcpdf&document_type=packing-slip&order_ids=5",
	];
	for (const [site, entry] of Object.entries(PORTAL_SITES)) {
		for (const pattern of entry.pdfLinks ?? []) {
			for (const path of pages)
				expect(pattern.test(path), `${site} ${pattern} ${path}`).toBe(false);
		}
	}
});

test("id-bearing invoice and receipt paths match their sites", () => {
	const samples = {
		"vexy-github": "/settings/billing/receipts/987/pdf",
		"vexy-dropbox": "/account/receipt/2099-01-abc1",
		"vexy-linkedin": "/psettings/purchase-history/invoice/55",
		"vexy-lemonsqueezy": "/my-orders/receipts/ord_1a2b",
		"vexy-paddle": "/invoices/txn_01ab",
		"vexy-amazon": "/documents/download/0a1b-2c3d/invoice.pdf",
		"vexy-ccihosting": "/accounts/dl.php?type=i&id=42",
		"vexy-brightdata": "/cp/billing/invoices/inv-2099-1",
		"vexy-zoom": "/billing/invoices/123456",
		"vexy-lambda": "/billing/invoices/in_1a2",
		"vexy-appsumo": "/account/receipts/99",
		"vexy-techivation":
			"/wp-admin/admin-ajax.php?action=generate_wpo_wcpdf&document_type=invoice&order_ids=1234&_wpnonce=ab12",
		"vexy-waproduction":
			"/my-account/?action=generate_wpo_wcpdf&document_type=invoice&order_ids=77&my-account=1",
		"vexy-codeweavers": "/account/orders/12345",
		"vexy-nordaccount": "/billing/invoices/inv-9",
	};
	for (const [site, path] of Object.entries(samples)) {
		expect(
			PORTAL_SITES[site].pdfLinks.some((pattern) => pattern.test(path)),
			`${site} ${path}`,
		).toBe(true);
	}
});

test("a WHMCS invoice view link is read as its PDF download link", async () => {
	const whmcs = portalConfig("vexy-ccihosting");
	const page = fakePage(
		{
			[whmcs.startUrl]: {
				links: [
					{
						href: "https://www.ccihosting.com/accounts/viewinvoice.php?id=42",
						text: "Invoice #42\n12 Jan 2099\n$20.00\nPaid",
						cells: ["Invoice #42", "12 Jan 2099", "$20.00", "Paid"],
					},
				],
			},
		},
		whmcs.startUrl,
	);
	const [list] = genericBillingCommands(whmcs);
	const rows = await list.func(page);
	expect(rows.map((row) => row.pdf_url)).toEqual([
		"https://www.ccihosting.com/accounts/dl.php?type=i&id=42",
	]);
	expect(
		whmcsPdfLink("https://www.ccihosting.com/accounts/viewinvoice.php?id=42", {
			mechanism: "stripe",
		}),
	).toBe("https://www.ccihosting.com/accounts/viewinvoice.php?id=42");
});

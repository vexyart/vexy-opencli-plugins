// this_file: lib/generic-billing.js
import { Strategy } from "@jackwener/opencli/registry";
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { toIsoDate } from "./dates.js";
import { fetchPdfFromNode, fetchPdfInPage } from "./download.js";
import { assertHost } from "./guard.js";
import { invoiceInput } from "./invoice-input.js";
import { parseMoney } from "./money.js";
import { orbPdfLinks } from "./orb.js";
import { isStripeInvoiceUrl, toStripePdfUrl } from "./stripe.js";
import { textFollowingLabel } from "./table.js";

const PAYMENT_HOSTS = [
	"invoice.stripe.com",
	"pay.stripe.com",
	"invoices.withorb.com",
	"assets.withorb.com",
];
const LOGIN_SELECTORS = [
	'input[type="password"]',
	'form[action*="login"]',
	'form[action*="sign-in"]',
];
const LOGIN_PATH =
	/(?:^|\/)(?:login|log-in|sign-in|signin|user_signin\.htm)(?:\/|$)/i;
const AMOUNT_LABELS = [
	"Credit balance",
	"Current balance",
	"Available credits",
];
const INVOICE_PDF_NAME = /\/(?:invoice|inv)(?:[._-][a-z0-9_-]+|[0-9]+)?\.pdf$/i;
const NON_INVOICE_DOCUMENT =
	/(?:^|[-_/.])(?:terms|conditions|privacy|policy|agreement)(?:$|[-_/.])/i;
const AUTH_HOST =
	/^(?:auth|authenticator|login|sso)(?:\.|-)|(?:^|\.)auth0\.com$/i;
const AUTH_ROUTE = /(?:^|\/)(?:auth(?:orize)?|oauth2?|sso|sign-up)(?:\/|$)/i;

const STRIPE_PORTAL_HOST = "billing.stripe.com";
// A customer-portal session opened from the vendor's dashboard. `/p/login/`
// would e-mail a sign-in link, so only an existing session link is followed.
export function isStripePortalSession(value) {
	try {
		const url = new URL(value);
		return (
			url.protocol === "https:" &&
			url.hostname === STRIPE_PORTAL_HOST &&
			/^\/p\/session\/[A-Za-z0-9_]+$/.test(url.pathname) &&
			!url.username &&
			!url.password
		);
	} catch {
		return false;
	}
}

// WHMCS client areas list invoices as viewinvoice.php?id=N (an HTML page);
// the PDF of the same invoice is dl.php?type=i&id=N beside it.
const WHMCS_VIEW = /^(\/(?:[\w-]+\/)*)viewinvoice\.php\?id=(\d+)$/;

export function whmcsPdfLink(value, config) {
	if (config.mechanism !== "whmcs") return value;
	try {
		const url = new URL(value);
		const view = WHMCS_VIEW.exec(`${url.pathname}${url.search}`);
		return view ? `${url.origin}${view[1]}dl.php?type=i&id=${view[2]}` : value;
	} catch {
		return value;
	}
}

function matchesPdfLink(url, pdfLinks) {
	return (pdfLinks ?? []).some((pattern) =>
		pattern.test(`${url.pathname}${url.search}`),
	);
}

export function classifyBillingLink(
	value,
	allowedHosts,
	directPdfPath,
	pdfLinks,
) {
	let url;
	try {
		url = assertHost(value, [...allowedHosts, ...PAYMENT_HOSTS]);
	} catch {
		return null;
	}
	if (isStripeInvoiceUrl(url.href))
		return { url: toStripePdfUrl(url.href), kind: "stripe_invoice" };
	if (
		url.hostname === "invoices.withorb.com" &&
		url.pathname === "/view" &&
		url.searchParams.has("token")
	) {
		return { url: url.href, kind: "orb_hosted" };
	}
	if (
		url.hostname === "assets.withorb.com" &&
		/^\/(?:invoice|receipt)\//.test(url.pathname)
	) {
		return { url: url.href, kind: "orb_pdf" };
	}
	if (
		!PAYMENT_HOSTS.includes(url.hostname) &&
		directPdfPath?.test(url.pathname) &&
		INVOICE_PDF_NAME.test(url.pathname) &&
		!NON_INVOICE_DOCUMENT.test(url.pathname)
	) {
		return { url: url.href, kind: "pdf" };
	}
	// Vendor download endpoints without a .pdf name, declared per site.
	if (
		!PAYMENT_HOSTS.includes(url.hostname) &&
		matchesPdfLink(url, pdfLinks) &&
		!NON_INVOICE_DOCUMENT.test(url.pathname)
	) {
		return { url: url.href, kind: "pdf" };
	}
	return null;
}

export function readLogin(selectors) {
	const loggedOut = selectors.some((selector) =>
		Boolean(document.querySelector(selector)),
	);
	const heading = [...document.querySelectorAll("h1,h2")].some((element) =>
		/^(?:create an account or log\s?in|sign in|log\s?in)(?:\b|$)/i.test(
			element.textContent.trim(),
		),
	);
	// Email-first sign-in pages have no password field yet: a visible e-mail or
	// username input whose form is submitted by a "continue / sign in" button.
	// A billing-settings form ("Save") does not count.
	const visible = (element) =>
		Boolean(
			element.offsetWidth ||
				element.offsetHeight ||
				element.getClientRects().length,
		);
	const emailFirst = [
		...document.querySelectorAll(
			'input[type="email"], input[autocomplete="username"], input[autocomplete="email"]',
		),
	]
		.filter(visible)
		.some((input) =>
			[
				...(input.form?.querySelectorAll('button, input[type="submit"]') ?? []),
			].some((button) =>
				/^(?:continue(?: with e-?mail)?|next|sign in|log\s?in|sign up or log in)$/i.test(
					(button.textContent || button.value || "").trim(),
				),
			),
		);
	return {
		origin: location.origin,
		host: location.hostname,
		path: location.pathname,
		loggedOut: loggedOut || heading || emailFirst,
	};
}

function readBillingLinks() {
	return [...document.querySelectorAll("a[href]")].map((anchor) => {
		const row = anchor.closest('tr,[role="row"],li') ?? anchor.parentElement;
		const cells = [...(row?.querySelectorAll('td,[role="cell"]') ?? [])]
			.map((cell) => cell.textContent.trim())
			.filter(Boolean);
		const text = row?.innerText ?? row?.textContent ?? "";
		return {
			href: anchor.href,
			text,
			cells: cells.length
				? cells
				: text
						.split(/[\t\n]+/)
						.map((part) => part.trim())
						.filter(Boolean),
		};
	});
}

function parseRow(link, pdfUrl) {
	const amount = link.cells.map((cell) => parseMoney(cell)).find(Boolean);
	const number =
		/(?:invoice|receipt)\s*(?:no\.?\s*|#)\s*([a-z0-9][a-z0-9_-]*)/i.exec(
			link.text,
		)?.[1];
	const date = link.cells.map(toIsoDate).find(Boolean);
	const status = link.cells.find((cell) =>
		/^(?:paid|unpaid|open|void|pending|refunded)$/i.test(cell),
	);
	return {
		...(number ? { number } : {}),
		...(date ? { date } : {}),
		...(amount ?? {}),
		...(status ? { status } : {}),
		pdf_url: pdfUrl,
	};
}

async function assertBillingPage(
	page,
	config,
	allowedHosts = config.allowedHosts,
) {
	const state = await page.evaluate(readLogin, [
		...LOGIN_SELECTORS,
		...(config.loginSelectors ?? []),
	]);
	const host = new URL(config.startUrl).hostname;
	if (
		state?.loggedOut ||
		LOGIN_PATH.test(state?.path ?? "") ||
		(config.loginHosts ?? []).includes(state?.host)
	) {
		throw new AuthRequiredError(
			host,
			undefined,
			`Please sign in at ${config.startUrl}`,
		);
	}
	try {
		assertHost(state?.origin, allowedHosts);
	} catch {
		if (
			AUTH_HOST.test(state?.host ?? "") ||
			AUTH_ROUTE.test(state?.path ?? "")
		) {
			throw new AuthRequiredError(
				host,
				undefined,
				`Please sign in at ${config.startUrl}`,
			);
		}
		throw new CommandExecutionError(
			"The billing page redirected outside the allowed origins.",
		);
	}
}

function invoiceLinkCandidate(value, pdfLinks) {
	try {
		const url = new URL(value);
		return (
			PAYMENT_HOSTS.includes(url.hostname) ||
			/\.pdf$/i.test(url.pathname) ||
			matchesPdfLink(url, pdfLinks)
		);
	} catch {
		return false;
	}
}

async function visibleInvoices(page, config) {
	const links = await page.evaluate(readBillingLinks);
	const invoices = new Map();
	let skipped = 0;
	for (const original of links) {
		const link = { ...original, href: whmcsPdfLink(original.href, config) };
		if (!invoiceLinkCandidate(link.href, config.pdfLinks)) continue;
		const classified = classifyBillingLink(
			link.href,
			config.allowedHosts,
			config.directPdfPath,
			config.pdfLinks,
		);
		if (!classified) {
			skipped++;
			continue;
		}
		const row = parseRow(link, classified.url);
		if (classified.kind === "pdf" && (!row.date || row.amount === undefined)) {
			skipped++;
			continue;
		}
		if (!invoices.has(classified.url)) invoices.set(classified.url, row);
	}
	if (skipped) console.warn(`Skipped ${skipped} unverified billing link(s).`);
	return [...invoices.values()];
}

// Follow a visible customer-portal link (never a button) and read its invoice history.
async function stripePortalInvoices(page, config) {
	const links = await page.evaluate(readBillingLinks);
	const portal = links.map((link) => link.href).find(isStripePortalSession);
	if (!portal) return [];
	try {
		await page.goto(portal);
	} catch {
		throw new CommandExecutionError(
			"Could not open the Stripe billing portal.",
		);
	}
	const portalConfig = {
		...config,
		allowedHosts: [STRIPE_PORTAL_HOST],
		directPdfPath: undefined,
		pdfLinks: [],
	};
	await assertBillingPage(page, portalConfig);
	await page
		.wait({ selector: 'a[href*="invoice.stripe.com"]', timeout: 12 })
		.catch(() => undefined);
	return visibleInvoices(page, portalConfig);
}

async function findInvoices(page, config) {
	const invoices = await visibleInvoices(page, config);
	if (invoices.length || !config.stripePortal) return invoices;
	return stripePortalInvoices(page, config);
}

async function listInvoices(page, config) {
	await assertBillingPage(page, config);
	const invoices = await findInvoices(page, config);
	if (!invoices.length) throw new EmptyResultError(`${config.site} invoices`);
	return invoices;
}

async function downloadInvoice(page, config, args) {
	const { url, number } = invoiceInput(args);
	const { out } = args;
	await assertBillingPage(page, config);
	const found =
		url ??
		(await findInvoices(page, config)).find(
			(invoice) => invoice.number === number,
		)?.pdf_url;
	if (!found) throw new EmptyResultError(`${config.site} invoice`);
	const classified = classifyBillingLink(
		found,
		config.allowedHosts,
		config.directPdfPath,
		config.pdfLinks,
	);
	if (!classified)
		throw new ArgumentError(
			"URL is outside the recognized billing download patterns.",
		);
	// The per-call environment URL is the orchestrator's validated listing result.
	if (args.url !== undefined && classified.kind === "pdf") {
		const listed = (await visibleInvoices(page, config)).some(
			(invoice) => invoice.pdf_url === classified.url,
		);
		if (!listed)
			throw new ArgumentError(
				"A direct PDF needs an invoice row with a date and amount.",
			);
	}
	const target = new URL(classified.url);
	if (classified.kind === "orb_hosted") {
		try {
			await page.goto(target.href);
		} catch {
			throw new CommandExecutionError("Could not open the Orb invoice.");
		}
		await assertBillingPage(page, config, ["invoices.withorb.com"]);
		const assets = await orbPdfLinks(page);
		return [
			await fetchPdfFromNode(assets.invoice ?? assets.receipt, out, [
				"assets.withorb.com",
			]),
		];
	}
	if (
		classified.kind === "pdf" &&
		target.origin === new URL(config.startUrl).origin
	) {
		return [await fetchPdfInPage(page, target.href, out)];
	}
	if (classified.kind === "stripe_invoice") {
		return [await fetchPdfFromNode(target.href, out, ["pay.stripe.com"])];
	}
	if (classified.kind === "orb_pdf") {
		return [await fetchPdfFromNode(target.href, out, ["assets.withorb.com"])];
	}
	return [await fetchPdfFromNode(target.href, out, config.allowedHosts)];
}

async function readCredits(page, config) {
	await assertBillingPage(page, config);
	for (const label of config.balanceLabels ?? AMOUNT_LABELS) {
		const balance = parseMoney(await page.evaluate(textFollowingLabel, label));
		if (balance)
			return [{ balance: balance.amount, currency: balance.currency }];
	}
	throw new EmptyResultError(`${config.site} credits`);
}

export function genericBillingCommands(config) {
	const start = assertHost(config.startUrl, config.allowedHosts);
	const shared = {
		site: config.site,
		domain: start.hostname,
		access: "read",
		strategy: Strategy.COOKIE,
		navigateBefore: start.href,
		defaultWindowMode: "background",
	};
	return [
		{
			...shared,
			name: "invoices",
			description: "List visible billing document links",
			columns: ["number", "date", "amount", "currency", "status", "pdf_url"],
			func: (page) => listInvoices(page, config),
		},
		{
			...shared,
			name: "invoice-pdf",
			description: "Save one invoice PDF",
			args: [
				{ name: "url", help: "Invoice URL" },
				{ name: "number", help: "Invoice number" },
				{ name: "out", required: true, help: "Absolute destination PDF path" },
			],
			columns: ["path", "bytes", "sha256"],
			func: (page, args) => downloadInvoice(page, config, args),
		},
		{
			...shared,
			name: "credits",
			description: "Read the visible credit balance when available",
			columns: ["balance", "currency"],
			func: (page) => readCredits(page, config),
		},
	];
}

/**
 * Commands for a vendor on per-customer subdomains: every command takes `--host`,
 * resolved by `resolve(host)` into a normal billing config before any navigation.
 */
export function tenantBillingCommands(site, domain, resolve) {
	const shared = {
		site,
		domain,
		access: "read",
		strategy: Strategy.COOKIE,
		navigateBefore: false,
		defaultWindowMode: "background",
	};
	const hostArg = {
		name: "host",
		required: true,
		help: "Customer billing host from the installation registry",
	};
	const withConfig = (read) => async (page, args) => {
		let config;
		try {
			config = resolve(args.host);
		} catch (error) {
			throw new ArgumentError(error.message);
		}
		await page.goto(config.startUrl);
		return read(page, config, args);
	};
	return [
		{
			...shared,
			name: "invoices",
			description: "List visible billing document links",
			args: [hostArg],
			columns: ["number", "date", "amount", "currency", "status", "pdf_url"],
			func: withConfig((page, config) => listInvoices(page, config)),
		},
		{
			...shared,
			name: "invoice-pdf",
			description: "Save one invoice PDF",
			args: [
				hostArg,
				{ name: "url", help: "Invoice URL" },
				{ name: "number", help: "Invoice number" },
				{ name: "out", required: true, help: "Absolute destination PDF path" },
			],
			columns: ["path", "bytes", "sha256"],
			func: withConfig((page, config, args) =>
				downloadInvoice(page, config, args),
			),
		},
		{
			...shared,
			name: "credits",
			description: "Read the visible credit balance when available",
			args: [hostArg],
			columns: ["balance", "currency"],
			func: withConfig((page, config) => readCredits(page, config)),
		},
	];
}

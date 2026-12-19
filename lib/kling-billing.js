// this_file: lib/kling-billing.js
// Kling orders: Membership → the subscription header's "Manage" → "Payments & Purchases" tab, a
// list of orders (one <li> per order with labelled items). The order API signs
// its requests, so the reader reads the dialog. It clicks only that header button and that tab.
// Each order's "Invoice" control opens a form that issues the invoice with the account's invoice
// details: the reader never touches it, nor the plan-card buttons, nor "Cancel". It leaves by
// navigating away. Orders carry a purchase code, not an invoice number: `number` is that code with
// `number_missing`. Read-only: lists orders and saves an already issued invoice's PDF.
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { fetchPdfFromNode } from "./download.js";

export const KLING = {
	host: "kling.ai",
	start: "https://kling.ai/app/membership/membership-plan",
	leave: "https://kling.ai/app",
	// An issued invoice's PDF, by purchase code, as the "Invoiced download" control fetches it.
	pdfHost: "d15-kling.klingai.com",
	pdfPath: "/bs2/upload-ylab-stunt-sgp/invoice/pdf/customer/",
};
const MONTHS = [
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
];

/** Browser callback: open the orders tab and read every order, or { auth } / { error }. */
export async function readKlingOrders(seconds) {
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const until = async (find) => {
		for (let waited = 0; waited < seconds * 1000; waited += 500) {
			const found = find();
			if (found) return found;
			await sleep(500);
		}
		return null;
	};
	if (location.host !== "kling.ai") return { auth: true };
	const text = (element) =>
		(element?.innerText ?? element?.textContent ?? "")
			.trim()
			.replace(/\s+/g, " ");
	// The subscription header's Manage. Its nearest card naming an expiry
	// holds exactly one Manage and no plan prices; a plan card's Manage never qualifies. Exactly one
	// button may qualify, and a recheck half a second later must pick the same one.
	const headerButton = () => {
		const qualifying = [...document.querySelectorAll("button")].filter(
			(button) => {
				if (text(button) !== "Manage") return false;
				let card = button.parentElement;
				for (
					let level = 0;
					card && level < 8 && !/Expiration Time/.test(text(card));
					level += 1
				)
					card = card.parentElement;
				if (
					!card ||
					!/Expiration Time/.test(text(card)) ||
					!/Subscription/.test(text(card))
				)
					return false;
				const manages = [...card.querySelectorAll("button")].filter(
					(other) => text(other) === "Manage",
				).length;
				return (
					manages === 1 &&
					!/\/\s*(Month|Year|mo)\b|Auto-renews|% Off|Upgrade|Try Now/i.test(
						text(card),
					)
				);
			},
		);
		return qualifying.length === 1 ? qualifying[0] : null;
	};
	const header = await until(() => {
		const first = headerButton();
		return first && first === headerButton() ? first : null;
	});
	if (header) {
		await sleep(500);
		if (headerButton() !== header)
			return {
				error: "The Kling subscription header changed while it was read.",
			};
	}
	if (!header) {
		if (
			document.querySelector('input[type="password"]') ||
			/log ?in|sign ?in/i.test(text(document.body).slice(0, 400))
		)
			return { auth: true };
		return {
			error: "The Kling membership page shows no subscription to manage.",
		};
	}
	header.click();
	const dialog = await until(() =>
		[
			...document.querySelectorAll(
				'[role="dialog"], [class*="dialog"], [class*="modal"]',
			),
		].find(
			(element) =>
				/Membership Plans/.test(text(element)) &&
				/Payments? & Purchases/.test(text(element)),
		),
	);
	if (!dialog) return { error: "The Kling Manage dialog did not open." };
	const tab = [...dialog.querySelectorAll("*")].find(
		(element) =>
			element.children.length === 0 &&
			/^Payments? & Purchases$/.test(text(element)),
	);
	if (!tab) return { error: "The Kling Payments & Purchases tab is missing." };
	tab.click();
	const items = await until(() => {
		const found = [...document.querySelectorAll("li")].filter((li) =>
			li.querySelector(".order-name"),
		);
		return found.length ? found : null;
	});
	if (!items) {
		// An explicit empty state counts as no orders; anything else is a list that did not load.
		if (/\bno (orders|purchases|records|data)\b/i.test(text(dialog)))
			return { orders: [] };
		return { error: "The Kling order list did not load." };
	}
	// A pager would mean orders beyond this list.
	if (
		dialog.querySelector('[class*="pagination"], [class*="pager"]') ||
		/\b(load|view|show) more\b/i.test(text(dialog))
	) {
		return {
			error: "The Kling order list is now paged; the reader needs updating.",
		};
	}
	const orders = items.map((li) => {
		const field = (label) => {
			const item = [...li.querySelectorAll(".item")].find(
				(element) => text(element.querySelector("label")) === label,
			);
			return item ? text(item).slice(label.length).trim() : null;
		};
		const tax = [...li.querySelectorAll(".tax-item")].map((item) => [
			text(item.querySelector(".tax-label")),
			text(item.querySelector(".tax-value")),
		]);
		return {
			name: text(li.querySelector(".order-name")),
			price: text(li.querySelector(".price .value")),
			symbol: text(li.querySelector(".price span")),
			tax: tax.find(([label]) => /^Tax/i.test(label))?.[1] ?? null,
			purchased: field("Purchased at"),
			code: field("Purchase code"),
			via: field("Purchase via"),
			invoice: text(li.querySelector(".invoice-status")),
		};
	});
	return { orders };
}

const amount = (value) => {
	const clean = String(value ?? "").replace(/[$,\s]/g, "");
	return /^\d+(\.\d+)?$/.test(clean) ? Number(clean) : null;
};

/** "Nov 12, 2026, 10:11:12" → 2026-11-12, or null. */
export function klingDate(value) {
	const match = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})/.exec(
		(value ?? "").trim(),
	);
	const month = match ? MONTHS.indexOf(match[1].toLowerCase()) : -1;
	return month < 0
		? null
		: `${match[3]}-${String(month + 1).padStart(2, "0")}-${match[2].padStart(2, "0")}`;
}

/** The order's invoice state: "Invoiced" (with a download control) or the "Invoice" button. */
export function klingInvoiceState(value) {
	const textValue = (value ?? "").trim();
	if (/^Invoiced\b/i.test(textValue)) return "issued";
	if (/^Invoice$/i.test(textValue)) return "not_issued";
	throw new CommandExecutionError(
		`Unknown Kling invoice state "${textValue}".`,
	);
}

/** One order as a row; missing fields fail loudly. */
export function projectKling(order) {
	const date = klingDate(order.purchased);
	const price = amount(order.price);
	const tax =
		order.tax === null || order.tax === undefined || order.tax === ""
			? 0
			: amount(order.tax);
	if (tax === null)
		throw new CommandExecutionError(
			`Kling order ${order.code || "(no code)"} has an unreadable tax.`,
		);
	if (!/^\d{6,}$/.test(order.code ?? "") || !date || price === null) {
		throw new CommandExecutionError(
			`Kling order ${order.code || "(no code)"} lacks a purchase code, date or price.`,
		);
	}
	if (order.symbol !== "$")
		throw new CommandExecutionError(
			`Kling order ${order.code} is not priced in US dollars.`,
		);
	return {
		number: order.code,
		date,
		amount: price,
		tax,
		currency: "USD",
		product: order.name ?? "",
		via: order.via ?? "",
		invoice: klingInvoiceState(order.invoice),
		number_missing: true,
	};
}

/** Every order the Kling account lists, newest first. */
export async function listKlingOrders(page, seconds = 30) {
	await page.goto(KLING.start);
	await page.wait({ time: 3 });
	let result;
	let failed = false;
	try {
		result = await page.evaluate(readKlingOrders, seconds);
	} catch (error) {
		failed = true;
		throw error;
	} finally {
		// Leave the dialog by navigation, never through its buttons; a failure here never hides the
		// reader's own error.
		try {
			await page.goto(KLING.leave);
		} catch (error) {
			if (!failed) throw error;
		}
	}
	if (!result || result.auth)
		throw new AuthRequiredError(
			KLING.host,
			undefined,
			`Please sign in at ${KLING.start}`,
		);
	if (result.error) throw new CommandExecutionError(result.error);
	if (!Array.isArray(result.orders))
		throw new CommandExecutionError("The Kling reader returned no list.");
	const rows = result.orders.map(projectKling);
	if (new Set(rows.map((row) => row.number)).size !== rows.length)
		throw new CommandExecutionError("Two Kling orders share a purchase code.");
	if (!rows.length) throw new EmptyResultError("vexy-klingai invoices");
	return rows.sort((a, b) => b.date.localeCompare(a.date));
}

/** The PDF address of an issued invoice, by the order's purchase code. */
export function klingInvoicePdfUrl(code) {
	if (!/^\d{6,}$/.test(String(code ?? "")))
		throw new ArgumentError("--number must be a Kling purchase code.");
	return `https://${KLING.pdfHost}${KLING.pdfPath}${code}.pdf`;
}

/**
 * Save the PDF of one listed order whose invoice is already issued. Never issues an invoice:
 * an order in the "Invoice" state (not issued) is refused, so issuing stays a person's click.
 */
export async function downloadKlingInvoice(page, args) {
	const code = String(args.number ?? "");
	const url = klingInvoicePdfUrl(code);
	const order = (await listKlingOrders(page)).find(
		(row) => row.number === code,
	);
	if (!order)
		throw new ArgumentError(
			"That purchase code is not in the Kling order list.",
		);
	if (order.invoice !== "issued")
		throw new ArgumentError(
			"That Kling order has no issued invoice; issue it in Kling first.",
		);
	return [await fetchPdfFromNode(url, args.out, [KLING.pdfHost])];
}

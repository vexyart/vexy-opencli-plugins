// this_file: tests/kling-billing.test.js
// Kling orders through a fake page and a fake DOM. Synthetic codes and amounts.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { klingDate, klingInvoicePdfUrl, projectKling, readKlingOrders } =
	await import("../lib/kling-billing.js");
await import("../vexy-klingai.js");
const list = definitions.get("vexy-klingai/invoices");
const pdf = definitions.get("vexy-klingai/invoice-pdf");
const order = (code, purchased, extra = {}) => ({
	name: "Pro - Monthly Subscription",
	price: "25.99",
	symbol: "$",
	tax: "0.00",
	purchased,
	code,
	via: "Stripe",
	invoice: "Invoice",
	...extra,
});
const fakePage = (result) => {
	const visits = [];
	return {
		visits,
		async goto(url) {
			visits.push(url);
		},
		async wait() {},
		async evaluate() {
			if (result instanceof Error) throw result;
			return result;
		},
	};
};

test("orders become dated rows marked number_missing, newest first, and the page is left by navigation", async () => {
	const page = fakePage({
		orders: [
			order("1000001", "Oct 3, 2099, 10:00:00", {
				invoice: "Invoiced download",
			}),
			order("1000002", "Nov 3, 2099, 10:00:00", { tax: "1.50" }),
		],
	});
	expect(await list.func(page, {})).toEqual([
		{
			number: "1000002",
			date: "2099-11-03",
			amount: 25.99,
			tax: 1.5,
			currency: "USD",
			product: "Pro - Monthly Subscription",
			via: "Stripe",
			invoice: "not_issued",
			number_missing: true,
		},
		{
			number: "1000001",
			date: "2099-10-03",
			amount: 25.99,
			tax: 0,
			currency: "USD",
			product: "Pro - Monthly Subscription",
			via: "Stripe",
			invoice: "issued",
			number_missing: true,
		},
	]);
	expect(page.visits).toEqual([
		"https://kling.ai/app/membership/membership-plan",
		"https://kling.ai/app",
	]);
	const failing = fakePage(new Error("boom"));
	await expect(list.func(failing, {})).rejects.toThrow("boom");
	expect(failing.visits.at(-1)).toBe("https://kling.ai/app");
});

test("sign-in, errors, empty lists and malformed orders fail with typed errors", async () => {
	await expect(list.func(fakePage({ auth: true }), {})).rejects.toMatchObject({
		code: "AUTH_REQUIRED",
	});
	await expect(
		list.func(fakePage({ error: "The Kling Manage dialog did not open." }), {}),
	).rejects.toThrow("did not open");
	await expect(list.func(fakePage({ orders: [] }), {})).rejects.toMatchObject({
		code: "EMPTY_RESULT",
	});
	await expect(
		list.func(
			fakePage({
				orders: [
					order("1000001", "Oct 3, 2099"),
					order("1000001", "Oct 3, 2099"),
				],
			}),
			{},
		),
	).rejects.toThrow("share a purchase code");
	expect(() => projectKling(order("", "Oct 3, 2099"))).toThrow("lacks");
	expect(() => projectKling(order("1000001", "soon"))).toThrow("lacks");
	expect(() =>
		projectKling(order("1000001", "Oct 3, 2099", { price: "free" })),
	).toThrow("lacks");
	expect(() =>
		projectKling(order("1000001", "Oct 3, 2099", { symbol: "€" })),
	).toThrow("US dollars");
	expect(() =>
		projectKling(order("1000001", "Oct 3, 2099", { invoice: "Pending" })),
	).toThrow("Unknown Kling invoice state");
	expect(klingDate("Sept 30, 2099, 01:02:03")).toBe("2099-09-30");
	expect(klingDate("2099-09-30")).toBeNull();
});

// A minimal DOM: elements with text, children, classes and a click log.
function el(tag, { text = "", cls = "", children = [], onClick } = {}) {
	const node = {
		tagName: tag.toUpperCase(),
		className: cls,
		children,
		parentElement: null,
		clicks: 0,
	};
	for (const child of children) child.parentElement = node;
	Object.defineProperty(node, "innerText", {
		get: () =>
			children.length ? children.map((c) => c.innerText).join(" ") : text,
	});
	node.click = () => {
		node.clicks += 1;
		onClick?.();
	};
	const all = () => children.flatMap((c) => [c, ...c.all()]);
	node.all = all;
	const matches = (n, selector) =>
		selector
			.split(",")
			.map((s) => s.trim())
			.some((s) => {
				if (s === "*") return true;
				if (s.includes(" ")) {
					const [outer, inner] = s.split(" ");
					return (
						matches(n, inner) &&
						n.parentElement &&
						matches(n.parentElement, outer)
					);
				}
				if (s.startsWith("."))
					return s
						.slice(1)
						.split(".")
						.every((c) => n.className.split(/\s+/).includes(c));
				if (s.startsWith("[class*="))
					return n.className.includes(/"([^"]+)"/.exec(s)[1]);
				if (s.startsWith("["))
					return /dialog|modal/.test(s) && /dialog/.test(n.className);
				return n.tagName === s.toUpperCase();
			});
	node.querySelectorAll = (selector) =>
		all().filter((n) => matches(n, selector));
	node.querySelector = (selector) => node.querySelectorAll(selector)[0] ?? null;
	return node;
}

test("the browser reader clicks only the header Manage and the orders tab, never Invoice or Cancel", async () => {
	const item = (label, value) =>
		el("div", {
			cls: "item",
			children: [el("label", { text: label }), el("span", { text: value })],
		});
	const invoice = el("span", { cls: "invoice-btn", text: "Invoice" });
	const li = el("li", {
		children: [
			el("h4", {
				children: [
					el("div", { cls: "order-name", text: "Pro - Monthly Subscription" }),
					el("div", { cls: "invoice-status", children: [invoice] }),
				],
			}),
			el("div", {
				cls: "item",
				children: [
					el("label", { text: "Price" }),
					el("div", {
						cls: "price",
						children: [
							el("span", { text: "$" }),
							el("span", { cls: "value", text: "25.99" }),
						],
					}),
				],
			}),
			item("Purchased at", "Nov 3, 2099, 10:00:00"),
			item("Purchase code", "1000002"),
			item("Purchase via", "Stripe"),
		],
	});
	const cancel = el("span", { text: "Cancel" });
	const list = el("ul", { children: [] });
	const tab = el("div", {
		text: "Payments & Purchases",
		onClick: () => {
			list.children.push(li);
			li.parentElement = list;
		},
	});
	const dialog = el("div", {
		cls: "dialog",
		children: [el("div", { text: "Membership Plans" }), tab, cancel, list],
	});
	const body = el("body", { children: [] });
	const header = el("button", {
		text: "Manage",
		onClick: () => {
			body.children.push(dialog);
			dialog.parentElement = body;
		},
	});
	const planCard = el("button", { text: "Manage" });
	const headerCard = el("div", {
		children: [
			el("div", {
				children: [
					el("div", {
						children: [
							el("div", {
								children: [
									el("span", {
										text: "Pro Monthly Subscription Expiration Time Dec 1, 2099",
									}),
									header,
								],
							}),
						],
					}),
				],
			}),
		],
	});
	body.children.push(
		headerCard,
		el("div", {
			children: [
				el("div", {
					children: [
						el("div", {
							children: [
								el("div", {
									children: [
										el("span", { text: "Pro $25.99 / Month" }),
										planCard,
									],
								}),
							],
						}),
					],
				}),
			],
		}),
	);
	for (const child of body.children) child.parentElement = body;
	globalThis.location = { host: "kling.ai" };
	globalThis.document = {
		body,
		querySelector: (s) => body.querySelector(s),
		querySelectorAll: (s) => body.querySelectorAll(s),
	};
	try {
		const result = await readKlingOrders(2);
		expect(result.orders).toEqual([
			{
				name: "Pro - Monthly Subscription",
				price: "25.99",
				symbol: "$",
				tax: null,
				purchased: "Nov 3, 2099, 10:00:00",
				code: "1000002",
				via: "Stripe",
				invoice: "Invoice",
			},
		]);
		expect([
			header.clicks,
			tab.clicks,
			planCard.clicks,
			invoice.clicks,
			cancel.clicks,
		]).toEqual([1, 1, 0, 0, 0]);
		globalThis.location = { host: "example.com" };
		expect(await readKlingOrders(1)).toEqual({ auth: true });
	} finally {
		delete globalThis.location;
		delete globalThis.document;
	}
});

// A page whose dialog opens on the header Manage and shows `orders` on the tab (or nothing).
function scene({
	headerText = "Pro Monthly Subscription Expiration Time Dec 1, 2099",
	planText = "Pro $25.99 / Month",
	shallow = false,
	withTab = true,
	showList = true,
	extra = [],
} = {}) {
	const invoice = el("span", { cls: "invoice-btn", text: "Invoice" });
	const cancel = el("span", { text: "Cancel" });
	const list = el("ul", { children: [] });
	const li = el("li", {
		children: [
			el("h4", {
				children: [
					el("div", { cls: "order-name", text: "Pro" }),
					el("div", { cls: "invoice-status", children: [invoice] }),
				],
			}),
		],
	});
	const tab = el("div", {
		text: withTab ? "Payments & Purchases" : "Membership Plans",
		onClick: () => {
			if (showList) {
				list.children.push(li);
				li.parentElement = list;
			}
		},
	});
	const dialog = el("div", {
		cls: "dialog",
		children: [
			el("div", { text: "Membership Plans Payments & Purchases" }),
			tab,
			cancel,
			list,
			...extra,
		],
	});
	const body = el("body", { children: [] });
	const open = () => {
		body.children.push(dialog);
		dialog.parentElement = body;
	};
	const header = el("button", { text: "Manage", onClick: open });
	const plan = el("button", { text: "Manage", onClick: open });
	if (shallow)
		body.children.push(
			el("div", {
				children: [
					el("span", { text: headerText }),
					header,
					el("span", { text: planText }),
					plan,
				],
			}),
		);
	else
		body.children.push(
			el("div", {
				children: [
					el("div", { children: [el("span", { text: headerText }), header] }),
				],
			}),
			el("div", {
				children: [
					el("div", { children: [el("span", { text: planText }), plan] }),
				],
			}),
		);
	for (const child of body.children) child.parentElement = body;
	globalThis.location = { host: "kling.ai" };
	globalThis.document = {
		body,
		querySelector: (q) => body.querySelector(q),
		querySelectorAll: (q) => body.querySelectorAll(q),
	};
	return { header, plan, invoice, cancel, tab };
}

test("ambiguous or plan-like Manage buttons are never clicked, and a list that does not load fails", async () => {
	try {
		let page = scene({
			planText:
				"Pro Monthly Subscription Expiration Time Dec 1, 2099 $25.99 / Month",
		});
		expect((await readKlingOrders(2)).orders).toHaveLength(1);
		expect([page.header.clicks, page.plan.clicks]).toEqual([1, 0]);
		page = scene({ shallow: true });
		expect(await readKlingOrders(1)).toEqual({
			error: "The Kling membership page shows no subscription to manage.",
		});
		expect([
			page.header.clicks,
			page.plan.clicks,
			page.invoice.clicks,
			page.cancel.clicks,
		]).toEqual([0, 0, 0, 0]);
		page = scene({
			planText: "Pro Monthly Subscription Expiration Time Dec 1, 2099",
		});
		expect(await readKlingOrders(1)).toEqual({
			error: "The Kling membership page shows no subscription to manage.",
		});
		expect([page.header.clicks, page.plan.clicks]).toEqual([0, 0]);
		page = scene({ withTab: false });
		expect(await readKlingOrders(1)).toEqual({
			error: "The Kling Payments & Purchases tab is missing.",
		});
		page = scene({ showList: false });
		expect(await readKlingOrders(1)).toEqual({
			error: "The Kling order list did not load.",
		});
		expect([page.invoice.clicks, page.cancel.clicks]).toEqual([0, 0]);
		page = scene({ extra: [el("div", { cls: "el-pagination", text: "1 2" })] });
		expect(await readKlingOrders(1)).toEqual({
			error: "The Kling order list is now paged; the reader needs updating.",
		});
	} finally {
		delete globalThis.location;
		delete globalThis.document;
	}
	expect(() =>
		projectKling(order("1000001", "Oct 3, 2099", { tax: "n/a" })),
	).toThrow("unreadable tax");
	const failing = {
		visits: [],
		async goto(url) {
			this.visits.push(url);
			if (url.endsWith("/app")) throw new Error("nav");
		},
		async wait() {},
		async evaluate() {
			throw new Error("reader");
		},
	};
	await expect(list.func(failing, {})).rejects.toThrow("reader");
}, 30000);

test("the command is a read", () => expect(list.access).toBe("read"));

test("an issued invoice's PDF address is built from the purchase code; other input is refused", () => {
	expect(klingInvoicePdfUrl("1000001")).toBe(
		"https://d15-kling.klingai.com/bs2/upload-ylab-stunt-sgp/invoice/pdf/customer/1000001.pdf",
	);
	expect(() => klingInvoicePdfUrl("../x")).toThrow("purchase code");
	expect(() => klingInvoicePdfUrl("")).toThrow("purchase code");
});

test("invoice-pdf refuses an order whose invoice is not issued, and never downloads", async () => {
	const page = fakePage({
		orders: [order("1000002", "Nov 3, 2099, 10:00:00")],
	});
	await expect(
		pdf.func(page, { number: "1000002", out: "/tmp/never.pdf" }),
	).rejects.toThrow("no issued invoice");
});

test("invoice-pdf refuses a purchase code the account does not list", async () => {
	const page = fakePage({
		orders: [order("1000002", "Nov 3, 2099, 10:00:00")],
	});
	await expect(
		pdf.func(page, { number: "1000009", out: "/tmp/never.pdf" }),
	).rejects.toThrow("not in the Kling order list");
});

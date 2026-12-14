// this_file: vexy-cloudflare.js
// Cloudflare invoices from the dashboard billing history (lib/cloudflare-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	CLOUDFLARE,
	listCloudflareInvoices,
} from "./lib/cloudflare-billing.js";

cli({
	site: "vexy-cloudflare",
	access: "read",
	domain: CLOUDFLARE.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List Cloudflare invoices of every account (number, date, amount, status)",
	example: "opencli --profile <profile> vexy-cloudflare invoices -f yaml",
	columns: ["number", "date", "amount", "currency", "type", "status"],
	func: (page) => listCloudflareInvoices(page),
});

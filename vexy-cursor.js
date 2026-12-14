// this_file: vexy-cursor.js
// Cursor invoices. The Cursor dashboard's billing tab now redirects to the Grok
// dashboard's billing page (grok.com/dashboard/billing), whose table (Date (UTC),
// Type, Reference, Status, Amount, Actions) lists the same Stripe invoices; each
// row's action links to the Stripe-hosted invoice. Read-only.
import { cli } from "@jackwener/opencli/registry";
import { readInvoiceTable, stripePortalCommands } from "./lib/stripe-portal.js";

const BILLING = "https://cursor.com/dashboard?tab=billing";
const TABLE = {
	stripeHost: "invoice.stripe.com",
	headers: {
		number: "Reference",
		status: "Status",
		amount: "Amount",
		date: "Date (UTC)",
		action: "Actions",
	},
};

const commands = stripePortalCommands({
	name: "vexy-cursor",
	host: "grok.com",
	invoicesUrl: BILLING,
	creditsUrl: BILLING,
	balanceLabel: "Credit balance",
	readInvoices: (page, site) => readInvoiceTable(page, site, TABLE),
}).filter((command) => command.name !== "credits");

for (const command of commands) cli(command);

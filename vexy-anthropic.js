// this_file: vexy-anthropic.js
import { cli } from "@jackwener/opencli/registry";
import { readInvoiceTable, stripePortalCommands } from "./lib/stripe-portal.js";

const BILLING = "https://platform.claude.com/spending/billing";
const TABLE = {
	stripeHost: "pay.stripe.com",
	headers: {
		number: "Invoice number",
		status: "Status",
		amount: "Cost",
		date: "Date",
		action: "Actions",
	},
};

const commands = stripePortalCommands({
	name: "vexy-anthropic",
	host: "platform.claude.com",
	invoicesUrl: BILLING,
	creditsUrl: BILLING,
	balanceLabel: "Credit balance",
	readInvoices: (page, site) => readInvoiceTable(page, site, TABLE),
});

for (const command of commands) cli(command);

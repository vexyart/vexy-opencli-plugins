// this_file: vexy-openai.js
import { cli } from "@jackwener/opencli/registry";
import { readInvoiceTable, stripePortalCommands } from "./lib/stripe-portal.js";

const BILLING = "https://platform.openai.com/settings/organization/billing";
const TABLE = {
	stripeHost: "invoice.stripe.com",
	headers: {
		number: "Invoice",
		status: "Status",
		amount: "Amount",
		date: "Created",
		action: "",
	},
};

const commands = stripePortalCommands({
	name: "vexy-openai",
	host: "platform.openai.com",
	invoicesUrl: `${BILLING}/history`,
	creditsUrl: `${BILLING}/overview`,
	balanceLabel: "API credit balance",
	readInvoices: (page, site) => readInvoiceTable(page, site, TABLE),
});

for (const command of commands) cli(command);

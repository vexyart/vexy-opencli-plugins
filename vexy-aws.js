// this_file: vexy-aws.js
// AWS invoices from the Billing console (lib/aws-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { AWS, DEFAULT_MONTHS, listAwsInvoices } from "./lib/aws-billing.js";

cli({
	site: "vexy-aws",
	access: "read",
	domain: AWS.domain,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List AWS invoices of the recent billing months (number, date, amount, status)",
	example: "opencli --profile <profile> vexy-aws invoices --months 24 -f yaml",
	args: [
		{
			name: "months",
			type: "int",
			default: DEFAULT_MONTHS,
			help: "Billing months to read, counting back from this one",
		},
		{
			name: "timeout",
			type: "int",
			default: 300,
			help: "Command timeout in seconds (one request per month)",
		},
	],
	columns: [
		"number",
		"date",
		"amount",
		"currency",
		"status",
		"type",
		"marketplace",
	],
	func: (page, args) => listAwsInvoices(page, args),
});

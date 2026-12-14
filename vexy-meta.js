// this_file: vexy-meta.js
// Meta ads invoices from one ad account's Payment activity (lib/meta-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import { DEFAULT_MONTHS, META, listMetaInvoices } from "./lib/meta-billing.js";

cli({
	site: "vexy-meta",
	access: "read",
	domain: META.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
	name: "invoices",
	description:
		"List Meta ads transactions of one ad account (VAT invoice id, date, amount, status)",
	example:
		"opencli --profile <profile> vexy-meta invoices --account <ad-account-id> --months 12 -f yaml",
	args: [
		{
			name: "account",
			type: "str",
			required: true,
			help: "Numeric ad account id (from the installation config, not stored here)",
		},
		{
			name: "business",
			type: "str",
			help: "Numeric business id owning the ad account (optional)",
		},
		{
			name: "months",
			type: "int",
			default: DEFAULT_MONTHS,
			help: "Months to read, counting back from this one",
		},
		{
			name: "timeout",
			type: "int",
			default: 600,
			help: "Command timeout in seconds",
		},
	],
	columns: [
		"number",
		"date",
		"amount",
		"currency",
		"status",
		"transaction",
		"number_missing",
	],
	func: (page, args) => listMetaInvoices(page, args),
});

// this_file: vexy-replicate.js
// Replicate usage invoices and credit from the billing page's own API (lib/replicate-billing.js). Read-only, list only.
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	REPLICATE,
	listReplicateInvoices,
	readReplicateCredits,
} from "./lib/replicate-billing.js";

const common = {
	site: "vexy-replicate",
	access: "read",
	domain: REPLICATE.host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};

cli({
	...common,
	name: "invoices",
	description:
		"List the Replicate usage invoices of the organisation the billing page shows (id, period start, total, status, page link)",
	example: "opencli --profile <profile> vexy-replicate invoices -f yaml",
	columns: [
		"number",
		"date",
		"period_end",
		"amount",
		"currency",
		"status",
		"type",
		"url",
		"number_missing",
	],
	func: (page) => listReplicateInvoices(page),
});

cli({
	...common,
	name: "credits",
	description:
		"Read the unused prepaid credit and the open invoice balance of that organisation",
	example: "opencli --profile <profile> vexy-replicate credits -f yaml",
	columns: ["unused_credit", "outstanding_balance", "currency"],
	func: (page) => readReplicateCredits(page),
});

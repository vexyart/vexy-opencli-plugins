// this_file: vexy-saldeo.js
import { cli, Strategy } from "@jackwener/opencli/registry";
import { EmptyResultError } from "@jackwener/opencli/errors";
import { readAutomationConfig } from "./saldeo/read-automation.js";
import { readContractors } from "./saldeo/read-contractors.js";
import { readDocuments } from "./saldeo/read-documents.js";
import { saldeoListCommands } from "./saldeo/read-lists.js";
import {
	saldeoStatementIndexCommand,
	saldeoTransactionCommand,
} from "./saldeo/read-transactions.js";
import { SALDEO } from "./saldeo/selectors.js";
import { saldeoWriteCommands } from "./saldeo/write.js";

const defaults = {
	site: "vexy-saldeo",
	domain: SALDEO.domain,
	strategy: Strategy.COOKIE,
	defaultWindowMode: "foreground",
};

const saldeoReadCommands = [
	{
		name: "contractors",
		description: "Read the complete SaldeoSMART contractor list",
		navigateBefore: SALDEO.contractorsUrl,
		args: [
			{
				name: "resolve-details",
				type: "boolean",
				default: true,
				help: "Open details only when needed to obtain a contractor ID or country",
			},
		],
		columns: [
			"saldeo_id",
			"name",
			"short_name",
			"nip",
			"country",
			"address",
			"email",
		],
		func: async (page, args = {}) => {
			const rows = await readContractors(page, {
				resolveDetails: args["resolve-details"] !== false,
			});
			if (!rows.length) throw new EmptyResultError("Saldeo contractors");
			return rows.map(({ detail_url, ...row }) => row);
		},
	},
	{
		name: "documents",
		description:
			"Read the complete SaldeoSMART document archive (document search page)",
		navigateBefore: SALDEO.documentSearchUrl,
		args: [
			{
				name: "only-missing-contractor",
				type: "boolean",
				default: false,
				help: "Return documents with an empty contractor field",
			},
			{
				name: "timeout",
				type: "int",
				default: 900,
				help: "Command timeout in seconds (the archive pages 100 documents at a time)",
			},
		],
		columns: [
			"doc_id",
			"number",
			"date",
			"period",
			"type",
			"contractor",
			"file_name",
		],
		func: async (page, args = {}) => {
			const rows = await readDocuments(
				page,
				args["only-missing-contractor"] === true,
			);
			if (!rows.length) throw new EmptyResultError("Saldeo documents");
			return rows;
		},
	},
	...saldeoListCommands,
	saldeoTransactionCommand,
	saldeoStatementIndexCommand,
	{
		name: "automation-config",
		description:
			"Read sensitive automation settings, including the PIN. Keep output local.",
		navigateBefore: SALDEO.automationUrl,
		columns: ["document_address", "whitelist", "pin"],
		func: async (page) => [await readAutomationConfig(page)],
	},
];

for (const command of saldeoReadCommands)
	cli({ ...defaults, access: "read", ...command });
for (const command of saldeoWriteCommands)
	cli({ ...defaults, siteSession: "persistent", ...command });

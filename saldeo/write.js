// this_file: saldeo/write.js
import { SALDEO } from "./selectors.js";
import {
	ADD_OPTIONAL_FIELDS,
	contractorAdd,
	contractorUpdate,
} from "./write-contractor.js";
import { documentFill } from "./write-document.js";

const text = (name, required = false) => ({ name, type: "str", required });
const apply = {
	name: "apply",
	type: "boolean",
	default: false,
	help: "Apply the change. The default preview never submits a form.",
};
const contractorFields = [
	text("name", true),
	text("short_name", true),
	text("country", true),
	text("contractor_type", true),
	...["address", "postal_code", "city"].map((name) => text(name)),
];
const contractorColumns = [
	"saldeo_id",
	"name",
	"short_name",
	"verified",
	"outcome",
];

export const saldeoWriteCommands = [
	{
		name: "document-fill",
		description:
			"Verify an exact supplier suggestion for one document or explicitly apply it",
		navigateBefore: SALDEO.documentsUrl,
		args: [text("doc_id", true), text("contractor"), apply],
		columns: [
			"doc_id",
			"before",
			"after",
			"verified",
			"outcome",
			"suggestion_exists",
		],
		func: documentFill,
	},
	{
		name: "contractor-add",
		description: "Check for a duplicate or explicitly add a contractor",
		navigateBefore: SALDEO.contractorsUrl,
		args: [
			...contractorFields,
			...ADD_OPTIONAL_FIELDS.map((name) => text(name)),
			apply,
		],
		columns: contractorColumns,
		func: contractorAdd,
	},
	{
		name: "contractor-update",
		description: "Preview or explicitly update a contractor’s basic data by ID",
		navigateBefore: SALDEO.contractorsUrl,
		args: [text("saldeo_id", true), ...contractorFields, apply],
		columns: contractorColumns,
		func: contractorUpdate,
	},
].map((command) => ({ ...command, access: "write" }));

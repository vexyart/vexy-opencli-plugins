// this_file: saldeo/write-contractor.js
import {
	ArgumentError,
	CommandExecutionError,
} from "@jackwener/opencli/errors";
import { navigateSaldeo } from "./browser.js";
import {
	fillContractorField,
	pickContractorOption,
	readContractorField,
	readContractorOption,
	setVendorOnly,
} from "./contractor-form.js";
import { readContractors } from "./read-contractors.js";
import { CONTRACTOR_FORM as FORM, SALDEO } from "./selectors.js";
import {
	assertFormPage,
	assertOneShotAvailable,
	clickControl,
	formUrl,
	guardUnload,
	normalized,
	numericId,
	submitOnce,
} from "./write-ui.js";

const LIST_PATH = new URL(SALDEO.contractorsUrl).pathname;
const BASIC_FIELDS = [
	"nip",
	"name",
	"short_name",
	"address",
	"postal_code",
	"city",
];
const REQUIRED_FIELDS = ["name", "short_name", "country", "contractor_type"];
export const ADD_OPTIONAL_FIELDS = [
	"contact_person",
	"email",
	"phone",
	"bank_name",
];

function privateFields(args, add) {
	if (args.nip !== undefined || args.bank_account !== undefined) {
		throw new ArgumentError(
			"Provide private contractor fields through VEXY_SALDEO_PRIVATE.",
		);
	}
	const input = process.env.VEXY_SALDEO_PRIVATE;
	if (input === undefined) return {};

	let fields;
	try {
		fields = JSON.parse(input);
	} catch {
		throw new ArgumentError("Invalid private Saldeo contractor payload.");
	}
	if (
		!fields ||
		typeof fields !== "object" ||
		Array.isArray(fields) ||
		Object.entries(fields).some(
			([key, value]) =>
				(key !== "nip" && !(add && key === "bank_account")) ||
				typeof value !== "string",
		)
	) {
		throw new ArgumentError("Invalid private Saldeo contractor payload.");
	}
	return fields;
}

function recordFrom(args, add = false) {
	const supplied = { ...args, ...privateFields(args, add) };
	const record = {};
	for (const key of [
		...BASIC_FIELDS,
		...REQUIRED_FIELDS,
		...ADD_OPTIONAL_FIELDS,
		"bank_account",
	]) {
		const value = supplied[key];
		if (value !== undefined && typeof value !== "string") {
			throw new ArgumentError(`Saldeo field ${key} must be text`);
		}
		if (value?.trim()) record[key] = value.trim();
	}
	if (REQUIRED_FIELDS.some((field) => !record[field])) {
		throw new ArgumentError(
			"Provide name, short_name, country and contractor_type",
		);
	}
	return record;
}

function receipt(record, outcome, saldeoId) {
	return {
		...(saldeoId ? { saldeo_id: saldeoId } : {}),
		name: record.name,
		short_name: record.short_name,
		verified: outcome === "applied" || outcome === "unchanged",
		outcome,
	};
}

function identityMatches(record, row) {
	const nip = (value) => normalized(value).replace(/[^a-z0-9]/gu, "");
	return (
		normalized(row.short_name) === normalized(record.short_name) ||
		normalized(row.name) === normalized(record.name) ||
		(Boolean(record.nip) && nip(row.nip) === nip(record.nip))
	);
}

async function openBasicForm(page, id) {
	// OpenCLI skips a same-URL navigation. Read persisted values on a fresh page.
	await navigateSaldeo(page, SALDEO.contractorsUrl, LIST_PATH);
	const path = SALDEO.contractorDetailsPath;
	await navigateSaldeo(page, formUrl(path, id), path);
	await assertFormPage(page, path, id);
	await page.wait({ selector: FORM.edit, timeout: 15 });
	await clickControl(page, FORM.edit);
	await page.wait({ selector: FORM.submit, timeout: 15 });
}

async function openAddForm(page) {
	const path = SALDEO.contractorAddPath;
	await navigateSaldeo(page, formUrl(path), path);
	await page.wait({ selector: FORM.username, timeout: 15 });
}

async function fillBasicForm(page, record, mode) {
	for (const field of BASIC_FIELDS) {
		if (record[field] !== undefined)
			await fillContractorField(page, field, record[field], false);
	}
	await pickContractorOption(page, [FORM.country], record.country, true);
	await pickContractorOption(
		page,
		FORM.region[mode],
		record.contractor_type,
		false,
	);
}

async function verifyBasicForm(page, record) {
	for (const field of BASIC_FIELDS) {
		if (
			record[field] !== undefined &&
			normalized(await readContractorField(page, field)) !==
				normalized(record[field])
		)
			return false;
	}
	const country = await readContractorOption(page, [FORM.country]);
	const region = await readContractorOption(page, FORM.region.update);
	return (
		normalized(country) === normalized(record.country) &&
		normalized(region) === normalized(record.contractor_type)
	);
}

async function checkAdded(page, record) {
	await navigateSaldeo(page, SALDEO.contractorsUrl, LIST_PATH);
	const rows = await readContractors(page, {
		match: (row) => identityMatches(record, row),
	});
	const found = rows.length === 1 ? rows[0] : null;
	if (!found?.saldeo_id) return null;
	const id = numericId(found.saldeo_id, "saldeo_id");
	await openBasicForm(page, id);
	return (await verifyBasicForm(page, record)) ? id : null;
}

async function commitAndVerify(page, record, spec, prepare, verify) {
	const release = await guardUnload(page);
	const discard = () =>
		navigateSaldeo(page, SALDEO.contractorsUrl, LIST_PATH).catch(
			() => undefined,
		);
	try {
		try {
			await prepare();
		} catch (error) {
			await discard();
			throw error;
		}
		let submitted;
		try {
			submitted = await submitOnce(page, spec.selector, spec);
		} catch {
			return receipt(record, "unknown", spec.id);
		}
		if (submitted === false) {
			await discard();
			throw new CommandExecutionError(
				"The Saldeo contractor save control was not available",
			);
		}
		if (submitted !== true) return receipt(record, "unknown", spec.id);
		try {
			await page.sleep(2);
			const id = await verify();
			return id
				? receipt(record, "applied", id)
				: receipt(record, "unknown", spec.id);
		} catch {
			return receipt(record, "unknown", spec.id);
		}
	} finally {
		await release();
	}
}

export async function contractorAdd(page, args) {
	const record = recordFrom(args, true);
	if (args.apply === true) assertOneShotAvailable(page);
	await navigateSaldeo(page, SALDEO.contractorsUrl, LIST_PATH);
	const rows = await readContractors(page, {
		match: (row) => identityMatches(record, row),
		resolveDetails: false,
	});
	if (rows.length) {
		// Refuse to add when there is any potential duplicate. Do not equate that
		// automatically with a confirmed matching set of requested details.
		throw new CommandExecutionError(
			"A matching Saldeo contractor already exists. Review it before adding",
		);
	}
	if (args.apply !== true) return [receipt(record, "preview")];

	await openAddForm(page);
	const spec = {
		selector: FORM.save,
		fallback: FORM.saveButtons,
		label: FORM.saveLabel,
		path: SALDEO.contractorAddPath,
	};
	return [
		await commitAndVerify(
			page,
			record,
			spec,
			async () => {
				await fillBasicForm(page, record, "add");
				await setVendorOnly(page);
				for (const field of [...ADD_OPTIONAL_FIELDS, "bank_account"]) {
					if (record[field] !== undefined)
						await fillContractorField(page, field, record[field], true);
				}
			},
			() => checkAdded(page, record),
		),
	];
}

export async function contractorUpdate(page, args) {
	const id = numericId(args.saldeo_id, "saldeo_id");
	const record = recordFrom(args);
	if (args.apply === true) assertOneShotAvailable(page);

	await openBasicForm(page, id);
	if (args.apply !== true) return [receipt(record, "preview", id)];
	if (await verifyBasicForm(page, record))
		return [receipt(record, "unchanged", id)];

	const spec = {
		selector: FORM.submit,
		path: SALDEO.contractorDetailsPath,
		id,
	};
	return [
		await commitAndVerify(
			page,
			record,
			spec,
			() => fillBasicForm(page, record, "update"),
			async () => {
				await openBasicForm(page, id);
				return (await verifyBasicForm(page, record)) ? id : null;
			},
		),
	];
}

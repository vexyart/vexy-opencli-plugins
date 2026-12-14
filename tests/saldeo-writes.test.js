// this_file: tests/saldeo-writes.test.js
import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import "./opencli-fixture.js";

const { saldeoWriteCommands } = await import("../saldeo/write.js");
const {
	CONTRACTOR_FORM: FORM,
	CONTRACTORS,
	DOCUMENTS,
	SALDEO,
} = await import("../saldeo/selectors.js");
const { exactSuggestion } = await import("../saldeo/write-document.js");
const commands = Object.fromEntries(
	saldeoWriteCommands.map((command) => [command.name, command.func]),
);
const documentArgs = { doc_id: "42", contractor: "Example Vendor" };
const selected = "Example Vendor, example (17)";

function control({ click = () => {}, textContent = "", ...extra } = {}) {
	return {
		click,
		textContent,
		getClientRects: () => [{}],
		getAttribute: () => null,
		...extra,
	};
}

function browser({ selectNodes, load, fill, afterSubmit }) {
	let location;
	let window;
	let oneShots = 0;
	let navigations = 0;
	const eventClass = class KeyboardEvent {};
	let context;
	const page = {
		get oneShots() {
			return oneShots;
		},
		get navigations() {
			return navigations;
		},
		async goto(url) {
			if (location?.href === url) return;
			if (window?.onbeforeunload && window.dirty)
				throw new Error("Unaccepted beforeunload");
			location = new URL(url);
			window = new EventTarget();
			window.onbeforeunload = () => false;
			load(location);
			navigations++;
			const document = {
				querySelectorAll: (selector) => selectNodes(selector, location),
				querySelector: (selector) => selectNodes(selector, location)[0] ?? null,
			};
			context = {
				location,
				document,
				window,
				URLSearchParams,
				KeyboardEvent: eventClass,
			};
		},
		async evaluate(fn, ...args) {
			return runInNewContext(`(${fn.toString()})(...args)`, {
				...context,
				args,
			});
		},
		async evaluateOnce(source) {
			oneShots++;
			const result = runInNewContext(source, context);
			afterSubmit?.();
			return result;
		},
		async fillText(selector, text) {
			fill(selector, text);
			window.dirty = true;
			return { filled: true, verified: true };
		},
		async wait() {},
		async sleep() {},
		async pressKey() {},
	};
	return page;
}

function documentPage({
	value = "",
	lostAck = false,
	differentReadback = false,
	ambiguous = false,
	visibleSuggestions = false,
	saveUnavailable = false,
} = {}) {
	let saved = value;
	let supplier = value;
	let hasQuery = false;
	let saves = 0;
	let fills = 0;
	let fieldEvents = 0;
	const page = browser({
		load() {
			supplier = saved;
			hasQuery = false;
		},
		fill(selector, text) {
			expect(selector).toBe(DOCUMENTS.supplier);
			fills++;
			supplier = text;
			hasQuery = true;
		},
		afterSubmit() {
			if (lostAck)
				throw new Error("Synthetic transport disconnected after dispatch");
		},
		selectNodes(selector) {
			if (selector === DOCUMENTS.supplier)
				return [
					control({
						value: supplier,
						dispatchEvent: () => {
							fieldEvents++;
						},
					}),
				];
			if (
				selector === DOCUMENTS.suggestionRows &&
				(hasQuery || visibleSuggestions)
			) {
				const first = control({
					textContent: selected,
					click: () => {
						supplier = selected;
					},
				});
				return ambiguous
					? [first, control({ textContent: "Example Vendor, another (19)" })]
					: [first];
			}
			if (selector === DOCUMENTS.save && !saveUnavailable)
				return [
					control({
						click: () => {
							saves++;
							saved = differentReadback ? "Different Vendor (18)" : supplier;
						},
					}),
				];
			return [];
		},
	});
	return {
		page,
		get saved() {
			return saved;
		},
		get saves() {
			return saves;
		},
		get fills() {
			return fills;
		},
		get fieldEvents() {
			return fieldEvents;
		},
	};
}

test.each([
	[false, null],
	[true, true],
])(
	"document verify-only only reads visible suggestions: %p",
	async (visibleSuggestions, suggestionExists) => {
		const fixture = documentPage({ visibleSuggestions });
		const [result] = await commands["document-fill"](
			fixture.page,
			documentArgs,
		);
		expect(result).toEqual({
			doc_id: "42",
			before: "",
			after: "",
			verified: false,
			outcome: "preview",
			suggestion_exists: suggestionExists,
		});
		expect(fixture.saved).toBe("");
		expect(fixture.fills).toBe(0);
		expect(fixture.fieldEvents).toBe(0);
		expect(fixture.saves).toBe(0);
		expect(fixture.page.oneShots).toBe(0);
		expect(fixture.page.navigations).toBe(2);
	},
);

test("document verify-only can resolve observations by ID alone, without claiming a contractor match", async () => {
	const fixture = documentPage({ value: selected });
	const [result] = await commands["document-fill"](fixture.page, {
		doc_id: "42",
	});
	expect(result).toMatchObject({
		before: selected,
		after: selected,
		verified: false,
		outcome: "unchanged",
	});
	expect(fixture.fills).toBe(0);
	expect(fixture.fieldEvents).toBe(0);
	expect(fixture.saves).toBe(0);
	await expect(
		commands["document-fill"](fixture.page, { doc_id: "42", apply: true }),
	).rejects.toMatchObject({ code: "ARGUMENT" });
});

test("only the exact existing contractor counts as already verified", async () => {
	for (const [value, verified] of [
		[selected, true],
		["Existing Vendor (88)", false],
	]) {
		const fixture = documentPage({ value });
		const [result] = await commands["document-fill"](fixture.page, {
			...documentArgs,
			apply: true,
		});
		expect(result).toMatchObject({
			before: value,
			after: value,
			verified,
			outcome: "unchanged",
		});
		expect(fixture.saves).toBe(0);
	}
});

test("document apply saves once and verifies the actual persisted contractor", async () => {
	const fixture = documentPage();
	const [result] = await commands["document-fill"](fixture.page, {
		...documentArgs,
		apply: true,
	});
	expect(result).toEqual({
		doc_id: "42",
		before: "",
		after: selected,
		verified: true,
		outcome: "applied",
	});
	expect(fixture.page.oneShots).toBe(1);
	expect(fixture.saves).toBe(1);
});

test("document apply preserves an existing contractor and refuses ambiguous candidates", async () => {
	const existing = documentPage({ value: "Existing Vendor (88)" });
	const uncertain = documentPage({ ambiguous: true });
	for (const [fixture, outcome] of [
		[existing, "unchanged"],
		[uncertain, "no_suggestion"],
	]) {
		const [result] = await commands["document-fill"](fixture.page, {
			...documentArgs,
			apply: true,
		});
		expect(result.outcome).toBe(outcome);
		expect(fixture.saves).toBe(0);
		expect(fixture.page.oneShots).toBe(0);
	}
	expect(
		exactSuggestion(
			[
				{ index: 0, text: selected },
				{ index: 3, text: selected },
			],
			documentArgs.contractor,
		),
	).toBe(3);
	expect(exactSuggestion([{ index: 0, text: selected }], "Example")).toBeNull();
});

test.each([{ lostAck: true }, { differentReadback: true }])(
	"document apply reports unknown without a second submit: %p",
	async (options) => {
		const fixture = documentPage(options);
		const [result] = await commands["document-fill"](fixture.page, {
			...documentArgs,
			apply: true,
		});
		expect(result).toMatchObject({ verified: false, outcome: "unknown" });
		expect(fixture.page.oneShots).toBe(1);
		expect(fixture.saves).toBe(1);
	},
);

test("a save control refusal before the click remains a typed error", async () => {
	const fixture = documentPage({ saveUnavailable: true });
	await expect(
		commands["document-fill"](fixture.page, { ...documentArgs, apply: true }),
	).rejects.toMatchObject({ code: "COMMAND_EXEC" });
	expect(fixture.page.oneShots).toBe(1);
	expect(fixture.saves).toBe(0);
});

test("an absent save acknowledgement after the click is unknown", async () => {
	const fixture = documentPage();
	const evaluateOnce = fixture.page.evaluateOnce.bind(fixture.page);
	fixture.page.evaluateOnce = async (source) => {
		await evaluateOnce(source);
	};
	const [result] = await commands["document-fill"](fixture.page, {
		...documentArgs,
		apply: true,
	});
	expect(result).toMatchObject({ outcome: "unknown", verified: false });
	expect(fixture.page.oneShots).toBe(1);
	expect(fixture.saves).toBe(1);
});

test.each([false, true])(
	"post-click cleanup cannot replace a save receipt: lost acknowledgement %p",
	async (lostAck) => {
		const fixture = documentPage({ lostAck });
		const evaluate = fixture.page.evaluate.bind(fixture.page);
		fixture.page.evaluate = (fn, ...args) => {
			if (fn.name === "restoreUnloadGuard")
				throw new Error("Synthetic cleanup transport failure");
			return evaluate(fn, ...args);
		};
		const [result] = await commands["document-fill"](fixture.page, {
			...documentArgs,
			apply: true,
		});
		expect(result).toMatchObject({
			outcome: lostAck ? "unknown" : "applied",
			verified: !lostAck,
		});
		expect(fixture.saves).toBe(1);
	},
);

const createArgs = {
	name: "Example Vendor",
	short_name: "example",
	country: "Polska",
	contractor_type: "Krajowy",
};

function contractorPage({ existing = false, lostAck = false } = {}) {
	let persisted = existing ? { ...createArgs } : null;
	let record = {};
	let options;
	let editing = false;
	let saves = 0;
	const id = "17";
	const selectorField = (selector) =>
		Object.entries(FORM.fields).find(([, candidates]) =>
			candidates.some(([qa]) => selector.startsWith(FORM.qa(qa))),
		)?.[0];
	const typeIds = ["contractorArea", "contractorAreaId"];
	const listControls = () => ({
		...control(),
		querySelectorAll(selector) {
			const colLabels = Object.values(CONTRACTORS.columns);
			if (selector === CONTRACTORS.headers)
				return colLabels.map((label) => ({ getAttribute: () => label }));
			if (selector !== CONTRACTORS.rows || !persisted) return [];
			return [
				{
					querySelectorAll: () =>
						Object.keys(CONTRACTORS.columns).map((key) =>
							control({ textContent: persisted[key] ?? "" }),
						),
					querySelector: () => ({
						getAttribute: () => `${SALDEO.contractorDetailsPath}?id=${id}`,
					}),
				},
			];
		},
	});
	const page = browser({
		load(location) {
			editing = location.pathname === SALDEO.contractorAddPath;
			options = undefined;
			record =
				location.pathname === SALDEO.contractorDetailsPath
					? { ...persisted }
					: {};
		},
		fill(selector, text) {
			const key = selectorField(selector);
			if (key) record[key] = text;
		},
		afterSubmit() {
			if (lostAck)
				throw new Error("Synthetic transport disconnected after dispatch");
		},
		selectNodes(selector) {
			if (selector === CONTRACTORS.table) return [listControls()];
			if (selector === CONTRACTORS.pageSize)
				return [control({ textContent: "300" })];
			if (selector === CONTRACTORS.pageInput) return [control({ value: "1" })];
			if (selector === FORM.edit)
				return [
					control({
						click: () => {
							editing = true;
						},
					}),
				];
			if (selector === FORM.submit || selector === FORM.save)
				return [
					control({
						click: () => {
							saves++;
							persisted = { ...record };
						},
					}),
				];
			if (!editing) return [];
			if (selector === FORM.options && options)
				return [
					control({
						textContent: createArgs[options],
						click: () => {
							record[options] = createArgs[options];
							options = undefined;
						},
					}),
				];
			if (
				selector.startsWith(FORM.qa(FORM.roles.contractor)) ||
				selector.startsWith(FORM.qa(FORM.roles.supplier))
			) {
				const role = control({
					checked: false,
					matches: () => true,
					click: () => {
						role.checked = !role.checked;
					},
				});
				return [role];
			}
			if (selector === FORM.qa(`${FORM.country}-input-selected`)) {
				return [
					control({
						textContent: record.country,
						click: () => {
							options = "country";
						},
					}),
				];
			}
			if (typeIds.some((id) => selector === FORM.qa(`${id}-input-selected`))) {
				return [
					control({
						textContent: record.contractor_type,
						click: () => {
							options = "contractor_type";
						},
					}),
				];
			}
			const key = selectorField(selector);
			return key ? [control({ value: record[key] ?? "" })] : [];
		},
	});
	return {
		page,
		id,
		get saves() {
			return saves;
		},
		get persisted() {
			return persisted;
		},
	};
}

test("contractor add previews without submitting and applies once with exact readback", async () => {
	const preview = contractorPage();
	const [before] = await commands["contractor-add"](preview.page, createArgs);
	expect(before).toMatchObject({ outcome: "preview", verified: false });
	expect(preview.saves).toBe(0);
	expect(preview.page.oneShots).toBe(0);

	const applied = contractorPage();
	const [result] = await commands["contractor-add"](applied.page, {
		...createArgs,
		apply: true,
	});
	expect(result).toMatchObject({
		saldeo_id: "17",
		outcome: "applied",
		verified: true,
	});
	expect(applied.saves).toBe(1);
	expect(applied.persisted).toEqual(createArgs);
});

test("contractor add refuses duplicate names and never submits the form", async () => {
	const fixture = contractorPage({ existing: true });
	await expect(
		commands["contractor-add"](fixture.page, { ...createArgs, apply: true }),
	).rejects.toMatchObject({ code: "COMMAND_EXEC" });
	expect(fixture.saves).toBe(0);
});

test("contractor update applies to the requested ID and verifies it after reopening", async () => {
	const fixture = contractorPage({ existing: true });
	const requested = {
		...createArgs,
		name: "Renamed Vendor",
		saldeo_id: fixture.id,
		apply: true,
	};
	const [result] = await commands["contractor-update"](fixture.page, requested);
	expect(result).toMatchObject({
		saldeo_id: fixture.id,
		name: "Renamed Vendor",
		outcome: "applied",
		verified: true,
	});
	expect(fixture.saves).toBe(1);
	expect(fixture.persisted.name).toBe("Renamed Vendor");
});

test("contractor update previews by ID and reports a lost acknowledgement as unknown", async () => {
	const fixture = contractorPage({ existing: true, lostAck: true });
	const requested = {
		...createArgs,
		name: "Renamed Vendor",
		saldeo_id: fixture.id,
	};
	const [preview] = await commands["contractor-update"](
		fixture.page,
		requested,
	);
	expect(preview).toMatchObject({
		saldeo_id: fixture.id,
		outcome: "preview",
		verified: false,
	});
	expect(fixture.saves).toBe(0);

	const [result] = await commands["contractor-update"](fixture.page, {
		...requested,
		apply: true,
	});
	expect(result).toMatchObject({
		saldeo_id: fixture.id,
		outcome: "unknown",
		verified: false,
	});
	expect(fixture.saves).toBe(1);
	expect(fixture.page.oneShots).toBe(1);
});

async function withPrivatePayload(payload, run) {
	const previous = process.env.VEXY_SALDEO_PRIVATE;
	process.env.VEXY_SALDEO_PRIVATE = payload;
	try {
		await run();
	} finally {
		if (previous === undefined) delete process.env.VEXY_SALDEO_PRIVATE;
		else process.env.VEXY_SALDEO_PRIVATE = previous;
	}
}

test("contractor add and update accept NIP and bank account only as private environment input", async () => {
	const privateFields = { nip: "EX-NIP", bank_account: "EX-ACCOUNT" };
	const add = contractorPage();
	const update = contractorPage({ existing: true });
	for (const command of saldeoWriteCommands.filter((item) =>
		item.name.startsWith("contractor-"),
	)) {
		expect(command.args.map((arg) => arg.name)).not.toContain("nip");
		expect(command.args.map((arg) => arg.name)).not.toContain("bank_account");
	}
	await withPrivatePayload(JSON.stringify(privateFields), async () => {
		const [result] = await commands["contractor-add"](add.page, {
			...createArgs,
			apply: true,
		});
		expect(result.verified).toBe(true);
		expect(add.persisted).toMatchObject(privateFields);
		expect(result).not.toHaveProperty("nip");
		expect(result).not.toHaveProperty("bank_account");
	});
	await withPrivatePayload(
		JSON.stringify({ nip: privateFields.nip }),
		async () => {
			const [result] = await commands["contractor-update"](update.page, {
				...createArgs,
				saldeo_id: update.id,
				apply: true,
			});
			expect(result.verified).toBe(true);
			expect(update.persisted.nip).toBe(privateFields.nip);
		},
	);
});

test("contractor commands refuse direct private arguments and redact invalid environment payloads", async () => {
	await expect(
		commands["contractor-add"](null, { ...createArgs, nip: "fixture-nip" }),
	).rejects.toMatchObject({ code: "ARGUMENT" });
	await withPrivatePayload('{"bank_account":"fixture-account"}', async () => {
		await expect(
			commands["contractor-update"](null, { ...createArgs, saldeo_id: "17" }),
		).rejects.toMatchObject({ code: "ARGUMENT" });
	});
	for (const payload of [
		"fixture-broken-json",
		'{"unexpected":"fixture-private-value"}',
		'{"nip":42}',
	]) {
		await withPrivatePayload(payload, async () => {
			try {
				await commands["contractor-add"](null, createArgs);
				throw new Error("Invalid private input unexpectedly accepted");
			} catch (error) {
				expect(error.code).toBe("ARGUMENT");
				expect(error.message).not.toContain(payload);
				expect(error.message).not.toContain("fixture-private-value");
			}
		});
	}
});

// this_file: saldeo/contractor-form.js
import { CommandExecutionError } from "@jackwener/opencli/errors";
import { saldeoEvaluate } from "./browser.js";
import { CONTRACTOR_FORM as FORM } from "./selectors.js";
import { clickControl, fillVerified, normalized, waitFor } from "./write-ui.js";

function activeSelector(selectors, input) {
	for (const selector of selectors) {
		for (const candidate of [
			`${selector}:is(${input})`,
			`${selector} :is(${input})`,
		]) {
			const nodes = [...document.querySelectorAll(candidate)];
			if (
				nodes.length === 1 &&
				nodes[0].getClientRects().length &&
				!nodes[0].disabled &&
				!nodes[0].readOnly
			) {
				return candidate;
			}
		}
	}
	return null;
}

function visibleSelector(selectors) {
	for (const selector of selectors) {
		const matches = [...document.querySelectorAll(selector)].filter(
			(el) => el.getClientRects().length && !el.disabled,
		);
		if (matches.length === 1) return selector;
	}
	return null;
}

function selectorCandidates(field) {
	return FORM.fields[field].flatMap(([qaId, control]) => [
		FORM.qa(qaId),
		...(control ? [FORM.control(control)] : []),
	]);
}

async function fieldSelector(page, field) {
	return saldeoEvaluate(
		page,
		activeSelector,
		selectorCandidates(field),
		FORM.input,
	);
}

export async function fillContractorField(page, field, value, optional) {
	const selector = await fieldSelector(page, field);
	if (!selector && optional) return;
	if (!selector)
		throw new CommandExecutionError(
			`The Saldeo ${field} control is unavailable`,
		);
	await fillVerified(page, selector, value);
}

function selectExactOption(selector, target) {
	const normalize = (text) =>
		text
			.normalize("NFC")
			.trim()
			.replace(/\s+/gu, " ")
			.toLocaleLowerCase("pl-PL");
	const matches = [...document.querySelectorAll(selector)].filter(
		(option) =>
			option.getClientRects().length &&
			option.getAttribute("aria-disabled") !== "true" &&
			normalize(option.textContent) === target,
	);
	if (matches.length !== 1) return false;
	matches[0].click();
	return true;
}

async function activateAutocomplete(page, candidates) {
	for (const id of candidates) {
		const selectors = FORM.autocompleteTriggers(id).map(FORM.qa);
		const trigger = await saldeoEvaluate(page, visibleSelector, selectors);
		if (!trigger) continue;
		await clickControl(page, trigger);
		return id;
	}
	throw new CommandExecutionError(
		"A Saldeo autocomplete control is unavailable",
	);
}

export async function pickContractorOption(page, candidates, value, typeFirst) {
	const active = await activateAutocomplete(page, candidates);
	if (typeFirst) {
		const input = await saldeoEvaluate(
			page,
			activeSelector,
			[FORM.autocompleteInput(active)],
			FORM.input,
		);
		if (input)
			await fillVerified(page, input, Array.from(value).slice(0, 6).join(""));
	}
	const picked = await waitFor(page, () =>
		saldeoEvaluate(page, selectExactOption, FORM.options, normalized(value)),
	);
	if (!picked)
		throw new CommandExecutionError(
			"No unique exact option was available in the Saldeo form",
		);
}

function checkRole(selector, inputSelector, value) {
	const root = document.querySelector(selector);
	const target = root?.matches(inputSelector)
		? root
		: root?.querySelector(inputSelector);
	if (!target || target.disabled) return false;
	if (target.checked !== value) target.click();
	return target.checked === value;
}

export async function setVendorOnly(page) {
	const contractor = await saldeoEvaluate(
		page,
		checkRole,
		FORM.qa(FORM.roles.contractor),
		FORM.checkbox,
		false,
	);
	const supplier = await saldeoEvaluate(
		page,
		checkRole,
		FORM.qa(FORM.roles.supplier),
		FORM.checkbox,
		true,
	);
	if (!contractor || !supplier)
		throw new CommandExecutionError("Could not confirm the vendor-only roles");
}

function readValue(selector) {
	const element = document.querySelector(selector);
	return element?.value ?? element?.textContent?.trim() ?? null;
}

export async function readContractorField(page, field) {
	const selector = await fieldSelector(page, field);
	return selector ? saldeoEvaluate(page, readValue, selector) : null;
}

export async function readContractorOption(page, candidates) {
	for (const id of candidates) {
		const selected = FORM.autocompleteTriggers(id)
			.filter(
				(trigger) =>
					trigger.endsWith("-input-selected") || trigger.endsWith("-input"),
			)
			.map(FORM.qa);
		const selector = await saldeoEvaluate(page, visibleSelector, selected);
		if (selector) return saldeoEvaluate(page, readValue, selector);
	}
	return null;
}

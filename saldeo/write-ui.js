// this_file: saldeo/write-ui.js
import { randomUUID } from "node:crypto";
import {
	ArgumentError,
	CommandExecutionError,
} from "@jackwener/opencli/errors";
import { requireSaldeo, saldeoEvaluate } from "./browser.js";
import { SALDEO } from "./selectors.js";

const UI_TIMEOUT_SECONDS = 15;

export function numericId(value, label) {
	const id = String(value ?? "");
	if (!/^\d+$/.test(id))
		throw new ArgumentError(`${label} must be a numeric ID`);
	return id;
}

export function normalized(value) {
	return String(value ?? "")
		.normalize("NFC")
		.trim()
		.replace(/\s+/gu, " ")
		.toLocaleLowerCase("pl-PL");
}

export async function assertFormPage(page, path, id) {
	await requireSaldeo(page, path);
	if (id === undefined) return;
	const actual = await saldeoEvaluate(page, () =>
		new URLSearchParams(location.search).get("id"),
	);
	if (actual !== id)
		throw new CommandExecutionError("The expected Saldeo record did not open");
}

export function formUrl(path, id) {
	const url = new URL(path, SALDEO.origin);
	if (id !== undefined) url.searchParams.set("id", id);
	return url;
}

export function assertOneShotAvailable(page) {
	if (typeof page.evaluateOnce !== "function") {
		throw new CommandExecutionError(
			"Upgrade OpenCLI before applying Saldeo edits",
		);
	}
}

export async function clickControl(page, selector) {
	const clicked = await saldeoEvaluate(
		page,
		(sel) => {
			const matches = [...document.querySelectorAll(sel)].filter(
				(element) => element.getClientRects().length > 0 && !element.disabled,
			);
			if (matches.length !== 1) return false;
			matches[0].click();
			return true;
		},
		selector,
	);
	if (!clicked)
		throw new CommandExecutionError(
			"The Saldeo control changed before it could be selected",
		);
}

export async function fillVerified(page, selector, text) {
	let filled;
	try {
		filled = await page.fillText(selector, text);
	} catch {
		throw new CommandExecutionError("Could not fill a Saldeo input");
	}
	if (!filled?.filled || !filled?.verified) {
		throw new CommandExecutionError(
			"A Saldeo input did not retain the requested value",
		);
	}
}

export async function waitFor(page, read, seconds = UI_TIMEOUT_SECONDS) {
	const until = Date.now() + seconds * 1000;
	do {
		const value = await read();
		if (value) return value;
		await page.sleep(0.25);
	} while (Date.now() < until);
	return null;
}

function installUnloadGuard(key) {
	// Dismiss only the unsaved-changes guard. Save-time alerts and confirmations
	// are not authorized and never acknowledged by automation.
	const prior = window.onbeforeunload;
	const suppress = (event) => event.stopImmediatePropagation();
	window.onbeforeunload = null;
	window.addEventListener("beforeunload", suppress, true);
	window[key] = { prior, suppress };
}

function restoreUnloadGuard(key) {
	const state = window[key];
	if (!state) return;
	window.removeEventListener("beforeunload", state.suppress, true);
	if (window.onbeforeunload === null) window.onbeforeunload = state.prior;
	delete window[key];
}

export async function guardUnload(page) {
	const key = `__vexy_unload_${randomUUID()}`;
	await page.evaluate(installUnloadGuard, key);
	return async () => {
		// When the page has navigated, the original handler no longer exists.
		try {
			await page.evaluate(restoreUnloadGuard, key);
		} catch {
			// Cleanup must not hide a save receipt or turn it into a pre-save error.
		}
	};
}

function submitBrowserForm(selector, fallbackSelector, label, expected) {
	if (
		location.origin !== expected.origin ||
		location.pathname !== expected.path
	)
		return false;
	const id = new URLSearchParams(location.search).get("id");
	if (expected.id !== undefined && expected.id !== id) return false;
	const visible = (el) =>
		el.getClientRects().length > 0 &&
		!el.disabled &&
		el.getAttribute("aria-disabled") !== "true";
	let matches = [...document.querySelectorAll(selector)].filter(visible);
	if (matches.length === 0 && fallbackSelector) {
		matches = [...document.querySelectorAll(fallbackSelector)].filter(
			(el) => visible(el) && el.textContent.trim() === label,
		);
	}
	if (matches.length !== 1) return false;
	matches[0].click();
	return true;
}

export async function submitOnce(
	page,
	selector,
	{ path, id, fallback, label },
) {
	// OpenCLI evaluate() may replay on context destruction. Never use it to save.
	const args = [selector, fallback, label, { origin: SALDEO.origin, path, id }];
	return page.evaluateOnce(
		`(${submitBrowserForm.toString()})(...${JSON.stringify(args)})`,
	);
}

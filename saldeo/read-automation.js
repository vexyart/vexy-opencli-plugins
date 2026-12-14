// this_file: saldeo/read-automation.js
import { CommandExecutionError } from "@jackwener/opencli/errors";
import { pollSaldeo, requireSaldeo } from "./browser.js";
import { AUTOMATION, SALDEO } from "./selectors.js";

// Runs in the page for live calls. Only the settings fields leave the page.
export function parseAutomationConfig(text, config, whitelistText) {
	const root = text === null ? document.querySelector(config.body) : null;
	const rendered = text ?? root?.innerText ?? "";
	const address = new RegExp(config.addressPattern, "i").exec(rendered);
	if (!address) return null;
	if (root) {
		const marked = [...root.querySelectorAll(config.whitelistElements)];
		const panels = new Set(marked);
		if (!panels.size) {
			const labels = [
				...root.querySelectorAll(config.whitelistHeadings),
			].filter((element) => {
				const label = element.textContent
					.trim()
					.replace(/\s+/g, " ")
					.replace(/:\s*$/, "")
					.toLowerCase();
				return config.whitelistLabels.includes(label);
			});
			const labelled = [...root.querySelectorAll(config.whitelistLabelled)];
			for (const element of labels) {
				const linked = labelled.filter(
					(panel) =>
						element.id &&
						panel
							.getAttribute("aria-labelledby")
							.split(/\s+/)
							.includes(element.id),
				);
				const containerTag = config.whitelistNativeContainers[element.tagName];
				if (linked.length) {
					for (const panel of linked) panels.add(panel);
				} else if (
					containerTag &&
					element.parentElement?.tagName === containerTag
				) {
					panels.add(element.parentElement);
				} else if (element.nextElementSibling?.matches(config.whitelistList)) {
					panels.add(element.nextElementSibling);
				}
			}
		}
		if (panels.size !== 1) return { error: "whitelist_not_identified" };
		const [panel] = panels;
		whitelistText =
			panel.tagName === "TEXTAREA"
				? panel.value
				: (panel.innerText ?? panel.textContent);
	}
	if (typeof whitelistText !== "string")
		return { error: "whitelist_not_identified" };
	const document_address = address[0];
	const adjacent = rendered.slice(address.index + document_address.length);
	const pin =
		new RegExp(config.adjacentPinPattern).exec(adjacent)?.[1] ??
		new RegExp(config.pinPattern, "i").exec(rendered)?.[1] ??
		"";
	const whitelist = [
		...new Set(
			[...whitelistText.matchAll(new RegExp(config.mailboxPattern, "gi"))]
				.map((match) => match[0])
				.filter(
					(mailbox) => !mailbox.split("@")[1].toLowerCase().includes("saldeo"),
				),
		),
	].sort();
	return { document_address, whitelist, pin };
}

export async function readAutomationConfig(page) {
	await requireSaldeo(page, new URL(SALDEO.automationUrl).pathname);
	const result = await pollSaldeo(
		page,
		parseAutomationConfig,
		[null, AUTOMATION],
		Boolean,
		"Saldeo automation settings",
	);
	if (result.error === "whitelist_not_identified") {
		throw new CommandExecutionError(
			"Could not identify a unique SaldeoSMART whitelist element.",
		);
	}
	return result;
}

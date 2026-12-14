// this_file: bank/statement.js
import { Strategy } from "@jackwener/opencli/registry";
import {
	ArgumentError,
	CommandExecutionError,
	TimeoutError,
} from "@jackwener/opencli/errors";

const WAIT_MS = 60_000;

function downloadOrigin(value, domain) {
	try {
		const url = new URL(value.replace(/^blob:/, ""));
		if (
			url.protocol === "https:" &&
			!url.username &&
			!url.password &&
			!url.port &&
			(url.hostname === domain || url.hostname.endsWith(`.${domain}`))
		)
			return url.origin;
	} catch {
		// A malformed or unavailable download URL cannot identify its provider.
	}
	throw new CommandExecutionError(
		"The completed download came from another origin.",
	);
}

export function bankStatementCommands({ site, domain, entry }) {
	const command = {
		site,
		domain,
		access: "read",
		strategy: Strategy.COOKIE,
		navigateBefore: false,
		siteSession: "persistent",
		defaultWindowMode: "foreground",
	};
	return [
		{
			...command,
			name: "statement-page",
			description:
				"Open the export page for a human-selected period (UNVERIFIED-LIVE)",
			args: [
				{
					name: "month",
					type: "string",
					required: true,
					help: "Period to select manually, YYYY-MM",
				},
			],
			columns: ["month"],
			func: async (page, { month }) => {
				if (
					typeof month !== "string" ||
					!/^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)
				) {
					throw new ArgumentError("Use a month in YYYY-MM format.");
				}
				await page.goto(entry);
				return [{ month }];
			},
		},
		{
			...command,
			name: "statement-download",
			description: "Wait for the operator’s export download (UNVERIFIED-LIVE)",
			args: [],
			columns: ["downloaded", "filename", "source_origin"],
			func: async (page) => {
				if (typeof page.waitForDownload !== "function") {
					throw new CommandExecutionError(
						"The browser bridge does not support download waits.",
					);
				}
				const result = await page.waitForDownload(domain, WAIT_MS);
				if (result.downloaded !== true) {
					if (result.id === undefined)
						throw new TimeoutError("Bank download", WAIT_MS / 1000);
					throw new CommandExecutionError(
						"The bank download did not complete.",
					);
				}
				if (typeof result.filename !== "string" || !result.filename) {
					throw new CommandExecutionError(
						"The browser did not provide the completed download path.",
					);
				}
				return [
					{
						downloaded: true,
						filename: result.filename,
						source_origin: downloadOrigin(
							result.finalUrl || result.url,
							domain,
						),
					},
				];
			},
		},
	];
}

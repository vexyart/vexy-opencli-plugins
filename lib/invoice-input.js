// this_file: lib/invoice-input.js
import { ArgumentError } from "@jackwener/opencli/errors";

/** Select one invoice reference without including its value in any diagnostics. */
export function invoiceInput(args) {
	const [url, number, envUrl] = [
		args.url,
		args.number,
		process.env.VEXY_INVOICE_URL,
	].map((value) => (value === "" || value === null ? undefined : value));
	const sources = [url, number, envUrl];
	const supplied = sources.filter((value) => value !== undefined);
	if (
		supplied.length !== 1 ||
		typeof supplied[0] !== "string" ||
		!supplied[0].trim()
	) {
		throw new ArgumentError(
			"Provide exactly one invoice reference via a URL, --number, or VEXY_INVOICE_URL.",
		);
	}
	return {
		url: url ?? envUrl,
		number,
	};
}

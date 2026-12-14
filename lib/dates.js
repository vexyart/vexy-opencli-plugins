// this_file: lib/dates.js
const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const localizedMonths = [
	"januar stycznia styczeń",
	"februar lutego luty",
	"märz maerz marca marzec",
	"april kwietnia kwiecień",
	"mai maja maj",
	"juni czerwca czerwiec",
	"juli lipca lipiec",
	"august sierpnia sierpień",
	"september września wrzesień",
	"oktober października październik",
	"november listopada listopad",
	"dezember grudnia grudzień",
].map((names) => names.split(" "));

function isoDate(year, month, day) {
	const y = Number(year);
	const m = Number(month);
	const d = Number(day);
	if (y < 1 || m < 1 || m > 12 || d < 1 || d > 31) return null;
	const date = new Date(0);
	date.setUTCFullYear(y, m - 1, d);
	if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
	return date.toISOString().slice(0, 10);
}

/** Parse ISO and common English, German and Polish billing dates. */
export function toIsoDate(value) {
	if (typeof value !== "string") return null;
	const text = value.trim().replace(/\s+/g, " ");
	const iso =
		/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]\d{1,2}:\d{2}.*)?$/.exec(text);
	if (iso) return isoDate(iso[1], iso[2], iso[3]);
	const numeric = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
	if (numeric) return isoDate(numeric[3], numeric[1], numeric[2]);
	const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
	if (dotted) return isoDate(dotted[3], dotted[2], dotted[1]);
	// Portals append a time ("Sep 27, 2026, 10:22 AM GMT+2") or an ordinal ("December 1st, 2026").
	const clock = "(?:,? \\d{1,2}:\\d{2}.*)?";
	const monthFirst = new RegExp(
		`^([a-z]+) (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})${clock}$`,
		"i",
	).exec(text);
	if (monthFirst) {
		return isoDate(
			monthFirst[3],
			months.indexOf(monthFirst[1].slice(0, 3).toLowerCase()) + 1,
			monthFirst[2],
		);
	}
	const dayFirst = new RegExp(
		`^(\\d{1,2})(?:st|nd|rd|th)? ([a-z]+),? (\\d{4})${clock}$`,
		"i",
	).exec(text);
	if (dayFirst) {
		const month = months.indexOf(dayFirst[2].slice(0, 3).toLowerCase());
		if (month >= 0) return isoDate(dayFirst[3], month + 1, dayFirst[1]);
	}
	const localized = /^(\d{1,2})\.? (\p{L}+) (\d{4})(?: r\.)?$/u.exec(
		text.normalize("NFC"),
	);
	if (localized) {
		const month = localizedMonths.findIndex((names) =>
			names.includes(localized[2].toLowerCase()),
		);
		return isoDate(localized[3], month + 1, localized[1]);
	}
	return null;
}

// this_file: generic/readers.js
import { toIsoDate } from "../lib/dates.js";
import { classifyBillingLink } from "../lib/generic-billing.js";
import { httpsUrl } from "../lib/guard.js";
import { parseMoney } from "../lib/money.js";

const paddleHosts = [
	"my.paddle.com",
	"invoices.paddle.com",
	"receipt.paddle.com",
	"buyer.paddle.com",
];
const lemonHosts = [
	"app.lemonsqueezy.com",
	"orders.lemonsqueezy.com",
	"receipts.lemonsqueezy.com",
];
export const providerOrigins = [
	"invoice.stripe.com",
	"pay.stripe.com",
	"invoices.withorb.com",
	"assets.withorb.com",
	...paddleHosts,
	...lemonHosts,
].map((host) => "https://" + host);

const billingPath =
	/(?:^|\/)(?:billing|invoice[s]?|payment[s]?|receipt[s]?|statement[s]?|transaction[s]?|order[s]?)(?:\/|$)/i;
const invoicePath = /(?:^|\/)(?:invoice[s]?|receipt[s]?)(?:\/|$)/i;
const nonInvoice =
	/(?:^|[-_/.])(?:terms|conditions|privacy|policy|agreement)(?:$|[-_/.])/i;
const statusLabel =
	/^(?:paid|unpaid|open|void|pending|refunded|opłacona|zapłacona|nieopłacona|oczekująca|bezahlt|offen|ausstehend|erstattet)$/iu;

function invoiceUrl(value, state, link) {
	let url;
	try {
		url = httpsUrl(value);
	} catch {
		return null;
	}
	const last = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
	try {
		if (
			/^(?:upcoming|preview|next|estimate)(?:\.pdf)?$/i.test(
				decodeURIComponent(last),
			)
		)
			return null;
	} catch {
		return null;
	}
	const provider = providerOrigins.includes(url.origin);
	if (provider) {
		const known = classifyBillingLink(url.href, []);
		if (known) return known.url;
		if (
			paddleHosts.includes(url.hostname) &&
			(invoicePath.test(url.pathname) ||
				(url.hostname === "receipt.paddle.com" &&
					url.pathname === "/" &&
					url.searchParams.has("receipt")))
		) {
			return url.href;
		}
		if (lemonHosts.includes(url.hostname) && invoicePath.test(url.pathname))
			return url.href;
	}
	if (!state.approved.includes(url.origin) || nonInvoice.test(url.pathname))
		return null;
	if (
		/\.pdf$/i.test(url.pathname) &&
		(link.history ||
			billingPath.test(state.path) ||
			billingPath.test(url.pathname))
	)
		return url.href;
	if (
		(link.caption || link.history) &&
		/\/(?:invoices?|receipts?)\/[^/]+/i.test(url.pathname)
	)
		return url.href;
	return null;
}

// Ranked amount headings: the paid total, then the gross or total amount, then a plain amount, then a
// (possibly per-unit) price or cost, so an earlier unit price never outranks the total.
const amountTiers = [
	"amount paid",
	"total(?: amount| due)?|total gross|gross|brutto|kwota brutto|gesamtbetrag|summe|suma",
	"amount(?: due)?|kwota|betrag|charge",
	"price|cost",
].map((tier) => new RegExp(`^(?:${tier})$`, "iu"));
// Paid and due amounts can be 0 on a real invoice that is unpaid or already settled.
const settlementLabel = /^(?:amount (?:paid|due)|total due)$/iu;
const invoiceLabels = {
	date: /^(?:date|created(?: on)?|paid on|issued?(?: on)?|(?:invoice|payment|issue|billing) date|data(?: wystawienia| płatności)?|datum|rechnungsdatum|zahlungsdatum)$/iu,
	number:
		/^(?:invoice(?: (?:number|no\.?|#|id))?|receipt(?: (?:number|no\.?|#))?|number|no\.?|#|(?:numer|nr) faktury|rechnungs(?:nummer|nr\.?)|belegnummer)$/iu,
	amount: { test: (label) => amountTiers.some((tier) => tier.test(label)) },
};
// Every tax noun the amount fallback excludes is also accepted inside an inclusive qualifier.
const taxWord = String.raw`(?:VAT|GST|HST|PST|QST|tax(?:es)?|MwSt\.?|USt\.?|\p{L}*steuer\p{L}*|podat\p{L}*)`;
const taxRate = String.raw`\d+(?:[.,]\d+)?\s*%`;
const inclusiveTaxQualifier = new RegExp(
	String.raw`\s+\(?(?:(?:incl\.?|including|inkl\.?|inc\.?|inclusive of)\s*` +
		String.raw`(?:${taxRate}\s*)?${taxWord}(?:\s*\(?${taxRate}\)?)?|(?:z|w tym)\s+(?:${taxRate}\s*)?${taxWord}(?:\s+VAT)?|with\s+tax)\)?$`,
	"iu",
);
// A tax-first qualifier ('Total (VAT incl.)', 'Tax-inclusive total') must be delimited and sit on a
// recognised amount label, so 'Sales tax incl.' or 'Total VAT incl.' never turn a tax component into the total.
const taxFirstQualifier = new RegExp(
	String.raw`\s*[(,]\s*${taxWord}(?:\s+${taxRate})?(?:\s+|\s*-\s*)` +
		String.raw`(?:included|incl\.?|inc\.?|inclusive)\)?$`,
	"iu",
);
const taxFirstPrefix = new RegExp(
	String.raw`^${taxWord}[- ]inclusive\s+`,
	"iu",
);
const labelledNumber =
	/^(?:invoice|receipt|faktura|rechnung)\s*(?:no\.?|nr\.?|#|number|:)\s*([a-z0-9][a-z0-9_/-]{0,40})$/iu;
const invoiceIdentifier =
	/^(?:inv(?:oice)?|rcpt|receipt|fv|fs)[-_/](?=[a-z0-9_/-]{1,32}$)[a-z0-9_/-]*[0-9][a-z0-9_/-]*$/iu;
const numberValue = /^[a-z0-9][a-z0-9_/-]{0,40}$/iu;
const currencyCodes = new Set(Intl.supportedValuesOf("currency"));
// Taxes, net amounts, fees, refunds, credits and subtotals are parts of an invoice, never its total.
const partialAmount = new RegExp(
	"(?<![\\p{L}\\p{N}])(?:" +
		[
			"tax(?:es)?",
			"vat",
			"gst",
			"hst",
			"pst",
			"qst",
			"mwst",
			"ust",
			"\\p{L}*steuer\\p{L}*",
			"podat\\p{L}*",
			"net",
			"netto",
			"nettobetrag",
			"zzgl",
			"exkl",
			"excl",
			"excluding",
			"ohne",
			"subtotal",
			"sub-total",
			"zwischensumme",
			"częściow\\p{L}*",
			"balance",
			"credits?",
			"gutschrift\\p{L}*",
			"discounts?",
			"rabatt?\\p{L}*",
			"refunds?",
			"erstattung\\p{L}*",
			"zwrot\\p{L}*",
			"fees?",
			"gebühr\\p{L}*",
			"opłat\\p{L}*",
		].join("|") +
		")(?![\\p{L}\\p{N}])",
	"iu",
);

function invoiceFields(fields) {
	const values = fields.flatMap(([label, value]) => {
		const separated = /^([^:]+):\s*(.+)$/u.exec(value);
		return separated
			? [
					[label, value],
					[separated[1], separated[2]],
				]
			: [[label, value]];
	});
	const headings = values.map(([rawLabel, value]) => {
		const label = rawLabel.replace(/\s*:$/u, "");
		// '(tax)' or '(VAT)' is an annotation, not a currency: strip only a known ISO 4217 code.
		const currency = [...label.matchAll(/\(([a-z]{3})\)/giu)]
			.map((match) => match[1].toUpperCase())
			.find((code) => currencyCodes.has(code));
		const unannotated = currency
			? label.replace(new RegExp(`\\s*\\(${currency}\\)\\s*`, "iu"), " ").trim()
			: label;
		const stripped = unannotated.replace(inclusiveTaxQualifier, "");
		const remainder = stripped
			.replace(taxFirstQualifier, "")
			.replace(taxFirstPrefix, "");
		const clean =
			remainder !== stripped && invoiceLabels.amount.test(remainder)
				? remainder
				: stripped;
		return { label: clean, value, currency };
	});
	const explicit = (field) =>
		headings.filter(({ label }) => invoiceLabels[field].test(label));
	const otherDates = headings.filter(
		({ label }) => !/\b(?:due|next|period|expires?)\b/iu.test(label),
	);
	const date = [...explicit("date"), ...otherDates]
		.map(({ value }) => toIsoDate(value))
		.find(Boolean);
	const otherAmounts = headings.filter(
		({ label }) => !partialAmount.test(label),
	);
	const ranked = amountTiers.flatMap((tier, rank) =>
		headings
			.filter(({ label }) => tier.test(label))
			.map((heading) => ({ ...heading, rank })),
	);
	// Only a zero paid or due amount (unpaid, or already settled) falls through to the next heading, and
	// only to a total-like one: the price|cost tier can be a unit price, so after a settlement zero it
	// never wins and the zero stands. A zero total, gross, amount or price stands, so a free or fully
	// credited invoice keeps 0.
	const parsed = (list) =>
		list
			.map(({ label, value, currency, rank }) => ({
				label,
				rank,
				money: parseMoney(value, currency),
			}))
			.filter(({ money }) => money);
	const priceRank = amountTiers.length - 1;
	const pick = (list) => {
		let settled = false;
		for (const { label, rank, money } of list) {
			const settlementZero = money.amount === 0 && settlementLabel.test(label);
			if (!settlementZero && !(settled && rank === priceRank)) return money;
			settled ||= settlementZero;
		}
		return list[0]?.money;
	};
	const amount = pick(parsed(ranked)) ?? pick(parsed(otherAmounts));
	const hasNumber = (value) =>
		numberValue.test(value) &&
		/\d/u.test(value) &&
		!toIsoDate(value) &&
		!/^(?:download|view|open|pdf|pobierz|zobacz|otwórz|herunterladen|anzeigen|öffnen)$/iu.test(
			value,
		);
	const number =
		explicit("number")
			.map(({ value }) => value)
			.find(hasNumber) ??
		headings
			.filter(({ label }) => !label)
			.map(
				({ value }) =>
					labelledNumber.exec(value)?.[1] ??
					(invoiceIdentifier.test(value) ? value : ""),
			)
			.find(hasNumber);
	const status = values
		.map(([, value]) => value)
		.find((cell) => statusLabel.test(cell));
	return { date, amount, number, status };
}

export function invoiceRows(state) {
	const rows = new Map();
	const urls = new Set();
	const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
	for (const link of state.links ?? []) {
		const pdfUrl = link.href ? invoiceUrl(link.href, state, link) : null;
		if ((link.href && !pdfUrl) || (pdfUrl && urls.has(pdfUrl))) continue;
		if (rows.has(link.row) && (!pdfUrl || rows.get(link.row).pdf_url)) continue;
		const { date, amount, number, status } = invoiceFields(link.fields);
		if (!date || date > latest || (!amount && !number)) continue;
		if (pdfUrl) urls.add(pdfUrl);
		rows.set(link.row, {
			...(number ? { number } : { number_missing: true }),
			date,
			...amount,
			...(status ? { status } : {}),
			...(pdfUrl ? { pdf_url: pdfUrl } : { target: "control" }),
			generic: true,
		});
	}
	return [...rows.values()];
}

const remainingLabels = [
	"available credits",
	"remaining credits",
	"credits remaining",
	"credits left",
	"credit balance",
	"prepaid credits",
	"api credit balance",
	"current balance",
	"remaining balance",
	"available balance",
	"balance",
	"plan credits",
	"credits",
	"tokens remaining",
	"token balance",
	"dostępne kredyty",
	"pozostałe kredyty",
	"saldo kredytów",
	"saldo",
	"pozostałe tokeny",
	"verfügbare credits",
	"verbleibende credits",
	"credit-guthaben",
	"guthaben",
	"kontostand",
	"verfügbares guthaben",
	"verbleibendes guthaben",
	"verbleibende token",
];
const usageLabels = [
	"current usage",
	"usage this month",
	"usage this period",
	"usage this billing period",
	"usage to date",
	"current spend",
	"spend this period",
	"plan usage",
	"usage",
	"bieżące użycie",
	"użycie w tym okresie",
	"wykorzystanie w tym miesiącu",
	"zużycie",
	"aktuelle nutzung",
	"nutzung in diesem zeitraum",
	"nutzung in diesem monat",
	"verbrauch",
];
const limitLabels = [
	"spend limit",
	"spending limit",
	"monthly spend limit",
	"monthly spending limit",
	"usage limit",
	"billing limit",
	"monthly budget",
	"limit wydatków",
	"miesięczny limit wydatków",
	"limit użycia",
	"budżet miesięczny",
	"ausgabenlimit",
	"monatliches ausgabenlimit",
	"nutzungslimit",
	"monatsbudget",
];
export const creditLabels = [
	...remainingLabels,
	...usageLabels,
	...limitLabels,
];

const normalization = (value) =>
	typeof value === "string"
		? value.trim().replace(/\s+/gu, " ").toLowerCase().normalize("NFC")
		: "";
const numericAmount = /^\+?[0-9][0-9., ]*$/u;
const display = { confidence: "low", generic: true };

function creditUnit(value) {
	if (/^(?:kredyt(?:y|ów)?|credits?|guthaben)$/iu.test(value)) return "credits";
	if (/^token(?:s|y|ów)?$/iu.test(value)) return "tokens";
	if (/^(?:requests?|żądania|żądań|anfragen)$/iu.test(value)) return "requests";
	return value === "%" ? "%" : null;
}

function creditValue(value, label) {
	const clean = value
		.trim()
		.replace(/\s+/gu, " ")
		.replace(
			/\s*(?:\/\s*(?:mo(?:nth)?|yr|year)|per (?:month|year)|pro monat|miesięcznie)$/iu,
			"",
		);
	const unitValue =
		/^(.*?)\s*(credits?|kredyt(?:y|ów)?|guthaben|token(?:s|y|ów)?|requests?|żądania|żądań|anfragen|%)$/iu.exec(
			clean,
		);
	if (!unitValue) {
		// Money's generic three-letter format would interpret "100 REQ" as a currency.
		const money = parseMoney(clean);
		if (money && money.currency !== "REQ")
			return {
				currency: money.currency,
				unit: money.currency,
				balance: money.amount,
			};
	}
	const inferred =
		/(?:^|[^\p{L}])(credits?|kredyt(?:y|ów)?|token(?:s|y|ów)?)(?=$|[^\p{L}])/iu.exec(
			label,
		)?.[1];
	const unit = creditUnit(unitValue?.[2] ?? inferred ?? "");
	const digits = unitValue?.[1]?.trim() ?? clean;
	const count =
		unit && numericAmount.test(digits) ? parseMoney(digits, "XTS") : null;
	return count ? { unit, balance: count.amount } : null;
}

function creditCandidate(value, label, kind) {
	if (kind === "usage") {
		// A labelled usage meter can show "12 / 100 credits" or "$4 of $25".
		const ratio = /^(.+?)\s*(?:\/|\bof\b|\bz\b|\bvon\b)\s*(.+)$/iu.exec(value);
		if (ratio) {
			const total = creditValue(ratio[2], label);
			const used =
				creditValue(ratio[1], label) ??
				(total && numericAmount.test(ratio[1].trim())
					? creditValue(ratio[1].trim() + " " + total.unit, label)
					: null);
			return used && total && used.unit === total.unit ? used : null;
		}
	}
	return creditValue(value, label);
}

export function creditRows(pairs) {
	for (const [kind, labels] of [
		["balance", remainingLabels],
		["usage", usageLabels],
		["spend_limit", limitLabels],
	]) {
		for (const label of labels) {
			const amounts = new Map();
			for (const pair of pairs) {
				if (
					normalization(pair.label) !== label ||
					typeof pair.value !== "string"
				)
					continue;
				const credit = creditCandidate(pair.value, label, kind);
				if (credit) amounts.set(`${credit.balance}:${credit.unit}`, credit);
			}
			if (amounts.size === 1)
				return [
					{
						...amounts.values().next().value,
						label,
						credit_kind: kind,
						...display,
					},
				];
		}
	}
	return [];
}

const currentPlanLabels = [
	"current plan",
	"your plan",
	"active plan",
	"your current plan",
	"current tier",
	"your tier",
	"current subscription",
	"active subscription",
	"your subscription",
	"aktualny plan",
	"twój plan",
	"obecny plan",
	"aktywny plan",
	"twoja subskrypcja",
	"aktualna subskrypcja",
	"aktueller tarif",
	"dein tarif",
	"ihr tarif",
	"aktiver tarif",
	"aktueller plan",
	"dein plan",
	"ihr plan",
	"aktives abonnement",
	"aktuelles abonnement",
	"dein abonnement",
	"ihr abonnement",
];
const planLabels = [
	"subscription plan",
	"plan name",
	"plan",
	"subscription",
	"tier",
	"plan subskrypcji",
	"nazwa planu",
	"subskrypcja",
	"pakiet",
	"tarif",
	"tarifname",
	"abonnement",
	"abo",
	"abonnementplan",
];
const renewalLabels = [
	"renewal date",
	"next renewal date",
	"next renewal",
	"renews on",
	"next billing date",
	"next invoice",
	"next invoice date",
	"next payment",
	"next payment date",
	"data odnowienia",
	"następne odnowienie",
	"odnowienie",
	"odnawia się",
	"odnowienie w dniu",
	"następna faktura",
	"następna data rozliczenia",
	"następna płatność",
	"verlängerungsdatum",
	"verlängert sich am",
	"nächste verlängerung",
	"nächste rechnung",
	"nächste abrechnung",
	"nächstes abrechnungsdatum",
	"nächste zahlung",
];
const trialLabels = [
	"trial ends",
	"trial ends on",
	"trial end date",
	"trial expiration",
	"koniec okresu próbnego",
	"okres próbny kończy się",
	"testphase endet",
	"testzeitraum endet",
];
const cancellationLabels = [
	"cancels on",
	"cancellation date",
	"cancels at",
	"ends on",
	"data anulowania",
	"data zakończenia subskrypcji",
	"anulowana w dniu",
	"wird gekündigt am",
	"gekündigt zum",
	"kündigungsdatum",
	"abo endet am",
];
const priceLabels = [
	"subscription price",
	"plan price",
	"recurring price",
	"cena subskrypcji",
	"cena planu",
	"abopreis",
	"tarifpreis",
];
const planStatusLabels = [
	"subscription status",
	"plan status",
	"status subskrypcji",
	"status planu",
	"abonnementstatus",
	"abo-status",
	"tarifstatus",
];
const billingPeriodLabels = [
	"billing period",
	"billing cycle",
	"subscription period",
	"billing interval",
	"okres rozliczeniowy",
	"cykl rozliczeniowy",
	"okres subskrypcji",
	"abrechnungszeitraum",
	"abrechnungszyklus",
	"abrechnungsintervall",
];
export const subscriptionLabels = [
	...currentPlanLabels,
	...planLabels,
	...renewalLabels,
	...trialLabels,
	...cancellationLabels,
	...priceLabels,
	...planStatusLabels,
	...billingPeriodLabels,
	"status",
];

const statusWords = new Set([
	"active",
	"trial",
	"trialing",
	"in trial",
	"past due",
	"past-due",
	"canceled",
	"cancelled",
	"canceling",
	"cancelling",
	"paused",
	"inactive",
	"expired",
	"unpaid",
	"aktywny",
	"aktywna",
	"okres próbny",
	"przeterminowana",
	"anulowany",
	"anulowana",
	"nieaktywny",
	"wygasł",
	"aktiv",
	"inaktiv",
	"testphase",
	"in der testphase",
	"überfällig",
	"gekündigt",
	"pausiert",
	"abgelaufen",
]);
const periodWords =
	/^(?:(?:billed |bills |every )?(?:weekly|monthly|quarterly|annually|annual|yearly|(?:1 )?(?:week|month|quarter|year)|3 months|12 months)|co (?:tydzień|miesiąc|kwartał|rok)|tygodniow[oy]|miesięczn(?:ie|y)|kwartaln(?:ie|y)|roczn(?:ie|y)|wöchentlich|monatlich|vierteljährlich|jährlich|pro (?:woche|monat|quartal|jahr)|1 (?:woche|monat|quartal|jahr))$/u;
const usageBased =
	/^(?:pay[- ]as[- ]you[- ]go|usage[- ]based|metered(?: billing)?|płać za użycie|rozliczenie za zużycie|verbrauchsabhängig|nutzungsbasiert|nach verbrauch)(?: (?:plan|tier|billing))?$/iu;
const fields = new Set([
	...subscriptionLabels,
	...creditLabels,
	"name",
	"status",
	"price",
	"pricing",
	"features",
	"choose plan",
	"select plan",
	"get started",
	"choose",
	"select",
	"change",
	"upgrade",
	"available",
	"compare",
	"view pricing",
	"nazwa",
	"cena",
	"funkcje",
	"wybierz plan",
	"preis",
	"funktionen",
	"tarif wählen",
]);

function planName(value) {
	const label = normalization(value);
	return value &&
		/^[\p{L}\p{N}][\p{L}\p{N} .+()&,'’\-–—]{0,59}$/u.test(value) &&
		!/^[a-z0-9_-]{24,}$/i.test(value) &&
		!/^\d+$/.test(value) &&
		!fields.has(label) &&
		!statusWords.has(label) &&
		!periodWords.test(label)
		? value
		: null;
}

function selectField(pairs, labels, parse) {
	for (const label of labels) {
		for (const pair of pairs) {
			if (normalization(pair.label) !== label || typeof pair.value !== "string")
				continue;
			const parsed = parse(pair.value.trim());
			if (parsed) return parsed;
		}
	}
	return null;
}

function labelledPlan(pairs, labels) {
	const plans = new Map();
	for (const { label, value } of pairs) {
		if (!labels.includes(normalization(label)) || typeof value !== "string")
			continue;
		const plan = planName(value.trim());
		if (plan) plans.set(normalization(plan), plan);
	}
	return plans;
}

export function subscriptionRows(pairs) {
	const marked = labelledPlan(pairs, currentPlanLabels);
	const plans = marked.size ? marked : labelledPlan(pairs, planLabels);
	// A grid of competing plans is not a current subscription.
	if (plans.size > 1) return [];
	const [plan] = plans.values();
	const renewal_date = selectField(pairs, renewalLabels, toIsoDate);
	const trial_end_date = selectField(pairs, trialLabels, toIsoDate);
	const cancellation_date = selectField(pairs, cancellationLabels, toIsoDate);
	const billing_period = selectField(pairs, billingPeriodLabels, (value) =>
		periodWords.test(normalization(value)) ? value : null,
	);
	const statuses =
		plan ||
		renewal_date ||
		trial_end_date ||
		cancellation_date ||
		billing_period
			? [...planStatusLabels, "status"]
			: planStatusLabels;
	const plan_status = selectField(pairs, statuses, (value) =>
		statusWords.has(normalization(value)) ? value : null,
	);
	if (
		!plan &&
		!renewal_date &&
		!trial_end_date &&
		!cancellation_date &&
		!plan_status &&
		!billing_period
	)
		return [];
	const price = selectField(pairs, priceLabels, (value) =>
		parseMoney(
			value.replace(
				/\s*(?:\/\s*(?:mo(?:nth)?|yr|year)|per (?:month|year)|monthly|annually|miesięcznie|pro monat)$/iu,
				"",
			),
		),
	);
	return [
		{
			...(plan ? { plan } : {}),
			...(plan && usageBased.test(plan) ? { plan_kind: "usage_based" } : {}),
			...(renewal_date ? { renewal_date } : {}),
			...(trial_end_date ? { trial_end_date } : {}),
			...(cancellation_date ? { cancellation_date } : {}),
			...(plan_status ? { plan_status } : {}),
			...(billing_period ? { billing_period } : {}),
			...(price ? { price: price.amount, currency: price.currency } : {}),
			...display,
		},
	];
}

export function creditsWithSubscription(pairs) {
	const [credit] = creditRows(pairs);
	const [subscription] = subscriptionRows(pairs);
	if (!subscription) return credit ? [credit] : [];
	const { price, currency, ...plan } = subscription;
	return [{ ...plan, ...credit }];
}

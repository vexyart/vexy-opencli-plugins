// this_file: generic/page.js
import {
	ArgumentError,
	CliError,
	CommandExecutionError,
} from "@jackwener/opencli/errors";
import { httpsUrl } from "../lib/guard.js";

export function registeredTarget({ url, target, origins } = {}) {
	if (
		(url === undefined) === (target === undefined) ||
		typeof origins !== "string"
	) {
		throw new ArgumentError(
			"Provide one page URL and its registered HTTPS origins.",
		);
	}
	const page = httpsUrl(url ?? target);
	const entries = origins.split(",");
	if (entries.length > 12 || entries.some((entry) => !entry.trim())) {
		throw new ArgumentError(
			"Provide between one and twelve registered HTTPS origins.",
		);
	}
	const approved = [
		...new Set(
			entries.map((entry) => {
				const origin = httpsUrl(entry.trim());
				if (origin.href !== origin.origin + "/") {
					throw new ArgumentError(
						"Registered origins must contain only scheme, host and optional port.",
					);
				}
				return origin.origin;
			}),
		),
	];
	if (!approved.includes(page.origin)) {
		throw new ArgumentError(
			"The page is outside the registered service origins.",
		);
	}
	return { page, approved };
}

// OpenCLI serializes this function for the browser. Keep its DOM helpers local.
function inspectPage({
	approved,
	operation,
	providerOrigins,
	labels,
	followTabs,
	activate,
	requested,
	sampleLabels,
}) {
	const { origin, host, pathname } = location;
	const billing = operation !== "keys-page";
	const page_relation =
		host !== requested.host
			? "other_host"
			: pathname !== requested.path
				? "same_host_other_path"
				: "same";
	const loginPath =
		/(?:^|\/)(?:login|log-in|sign-in|signin|sign_in|sso|oauth2?)(?:\/|$)/i;
	const authRoute =
		loginPath.test(pathname) ||
		(billing && /(?:^|\/)auth(?:\/|$)/i.test(pathname));
	if (!billing && authRoute) return { state: "login_required" };
	if (!approved.includes(origin)) {
		return {
			state:
				billing && (authRoute || page_relation === "other_host")
					? "redirect"
					: "blocked",
			page_relation,
			authRoute,
		};
	}
	const privateSelector = [
		"input",
		"textarea",
		"pre",
		"code",
		"[contenteditable]",
		'[role="textbox"]',
		"[data-secret]",
		"[data-token]",
		"[data-api-key]",
		"[data-copy]",
		"[data-clipboard-text]",
	].join(",");
	function privateLooking(element) {
		for (
			let item = element;
			item;
			item = item.parentElement ?? item.getRootNode?.().host
		) {
			if (
				item.matches(privateSelector) ||
				/(?:secret|password|token[-_]?value|api[-_]?key[-_]?value|(?:^|\s)(?:api[-_]?key|access[-_]?token)(?:$|\s))/i.test(
					[
						item.id,
						item.getAttribute("class"),
						item.getAttribute("data-testid"),
					].join(" "),
				)
			)
				return true;
		}
		return false;
	}
	function visible(element) {
		const view = element.ownerDocument?.defaultView;
		const style = view
			? view.getComputedStyle(element)
			: getComputedStyle(element);
		return (
			(element.getClientRects().length > 0 || style.display === "contents") &&
			style.visibility === "visible"
		);
	}
	function safeValue(value) {
		const text = value?.trim().replace(/\s+/gu, " ") || "";
		return text.length <= 120 &&
			!/\b(?:sk[-_]|pk[-_](?:live|test)|gh[pousr]_|(?:api[ _-]?key|token|password)\s*[:=]\s*\S)/i.test(
				text,
			)
			? text
			: "";
	}
	function safeText(element, limit = 120) {
		if (!element || privateLooking(element) || !visible(element)) return "";
		const pieces = [];
		let remaining = 36;
		let length = 0;
		function collect(node) {
			if (--remaining < 0 || length > limit) return;
			if (node.nodeType === 3) {
				length += node.nodeValue.length;
				if (length <= limit) pieces.push(node.nodeValue);
			} else if (
				node.nodeType === 1 &&
				!privateLooking(node) &&
				visible(node)
			) {
				for (const child of node.childNodes) {
					collect(child);
					if (remaining < 0 || length > limit) break;
				}
			}
		}
		collect(element);
		if (remaining < 0 || length > limit) return "";
		return safeValue(pieces.join(" "));
	}
	const invoiceCards =
		'article,li,[role="listitem"],[class*="invoice-card"],[class*="receipt-card"],[data-testid*="invoice-card"],[data-testid*="receipt-card"]';
	const loginHeading = /^(?:sign[ -]?in|log[ -]?in)(?:\s+to\b.*)?$/i;
	const loginParagraph =
		/^(?:(?:sign|log)[ -]?in|please (?:sign|log)[ -]?in to continue)[.!]?$/i;
	if (
		operation === "credits" ||
		operation === "subscriptions" ||
		operation === "invoices"
	) {
		return inspectBilling();
	}
	function loginCue(field) {
		const form = field.form ?? field.closest("form");
		if (!form) return false;
		const prompt = form.previousElementSibling;
		if (
			prompt?.matches("p") &&
			visible(prompt) &&
			/^please (?:sign|log)[ -]?in to continue[.!]?$/i.test(safeText(prompt))
		) {
			return true;
		}
		// Form prose such as password-change advice may mention signing in; only an exact phrase counts.
		return (
			loginPath.test((form.getAttribute("action") || "").split(/[?#]/)[0]) ||
			Array.from(
				form.querySelectorAll(
					'h1,h2,h3,[role="heading"],p,button,input[type="submit"]',
				),
			).some(
				(label) =>
					visible(label) &&
					(label.matches("p") ? loginParagraph : loginHeading).test(
						label.getAttribute("aria-label") ||
							(label.matches("input")
								? label.getAttribute("value")
								: safeText(label)),
					),
			)
		);
	}
	function editable(field) {
		return !field.matches(":disabled,[disabled],[readonly]");
	}
	function controlLabel(element) {
		if (element.matches(':disabled,[aria-disabled="true"]')) return "";
		return element.getAttribute("aria-label")?.trim() || safeText(element);
	}
	function signOut(label) {
		return /^(?:sign|log)[ -]?out$/i.test(label);
	}
	if (operation === "keys-page") {
		const createLabel =
			/^(?:create|generate|add)(?: (?:a|an))?(?: new)? (?:api |access |secret )?(?:key|token)$/i;
		if (
			Array.from(
				document.querySelectorAll(
					'form[action*="login"],form[action*="sign-in"]',
				),
			).some(visible) ||
			Array.from(document.querySelectorAll("h1,h2")).some((el) =>
				loginHeading.test(safeText(el)),
			)
		) {
			return { state: "login_required" };
		}
		let create = false;
		let signedIn = false;
		for (const element of document.querySelectorAll(
			'button,[role="button"],a[href]',
		)) {
			if (privateLooking(element) || !visible(element)) continue;
			const label = controlLabel(element);
			create ||= createLabel.test(label);
			signedIn ||= signOut(label);
		}
		const login = Array.from(
			document.querySelectorAll('input[type="password"]'),
		).some(
			(field) =>
				visible(field) &&
				(loginCue(field) || (editable(field) && !create && !signedIn)),
		);
		if (login) return { state: "login_required" };
		return { state: "ready", origin, create };
	}
	function inspectBilling() {
		const knownLabels = new Set(labels);
		const selection =
			'[aria-selected="true"],[aria-pressed="true"],[aria-checked="true"],[data-state="checked"],[data-state="active"],[data-selected="true"]';
		const invoices = operation === "invoices";
		const candidateSelector =
			(invoices
				? 'a,button,[role="button"],[role="tab"],[role="link"],table,[role="table"],[role="grid"],dl,iframe,' +
					invoiceCards +
					","
				: "") +
			'dt,th,td,label,[data-label],[data-testid],[aria-label],[role="heading"],h1,h2,h3,h4,h5,h6,strong,b,span,p,div,a,button,' +
			selection;
		const heading = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
		const nodes = [];
		const textParts = [];
		const outsideChrome = [];
		const chrome =
			'nav,header,footer,[role="navigation"],[role="banner"],[role="contentinfo"]';
		const sampleNodes = [];
		const previousHeadings = new Map();
		let remainingNodes = 10000;
		let remainingText = 64000;
		let mainFound = false;
		let mainNonempty = false;
		let signedIn = false;
		let editablePassword = false;
		let inlineLogin = false;
		let loginForm = false;
		let hasLoginHeading = false;
		let hasShadow = false;
		// shortcut: the caps keep the read bounded, raise them only with large-page evidence.
		function scan(element, inMain = false, inChrome = false) {
			if (
				--remainingNodes < 0 ||
				!visible(element) ||
				element.matches('script,style,template,noscript,[aria-hidden="true"]')
			)
				return;
			if (element.matches('input[type="password"]')) {
				editablePassword ||= editable(element);
				inlineLogin ||= Boolean(loginCue(element));
			}
			if (element.matches('form[action*="login"],form[action*="sign-in"]'))
				loginForm = true;
			if (privateLooking(element)) return;
			if (element.matches('button,[role="button"],a[href]'))
				signedIn ||= signOut(controlLabel(element));
			if (element.matches('main,[role="main"]')) {
				mainFound = true;
				inMain = true;
			}
			inChrome ||= element.matches(chrome);
			if (element.matches(candidateSelector)) nodes.push(element);
			if (sampleLabels) {
				const scope = element.getRootNode?.() ?? element.ownerDocument;
				sampleNodes.push([element, previousHeadings.get(scope)]);
				if (element.matches(heading)) previousHeadings.set(scope, element);
			}
			if (
				!inChrome &&
				element.matches("h1,h2") &&
				loginHeading.test(safeText(element))
			)
				hasLoginHeading = true;
			for (const child of element.childNodes) {
				if (remainingNodes < 0) break;
				if (child.nodeType === 1) scan(child, inMain, inChrome);
				else if (child.nodeType === 3 && child.nodeValue.trim()) {
					if (inMain) mainNonempty = true;
					if (remainingText > 0) {
						const text = child.nodeValue.slice(0, remainingText);
						textParts.push(text);
						if (!inChrome) outsideChrome.push(text);
						remainingText -= text.length + 1;
					}
				}
			}
			if (element.shadowRoot) {
				hasShadow = true;
				for (const child of element.shadowRoot.children) {
					if (remainingNodes < 0) break;
					scan(child, inMain, inChrome);
				}
			}
			if (element.matches("iframe")) {
				// Browsers return no contentDocument for a foreign or sandboxed frame.
				const frame = element.contentDocument;
				if (frame?.defaultView?.origin === origin && frame.body)
					scan(frame.body, inMain, inChrome);
			}
		}

		if (document.body) {
			scan(document.body);
		} else {
			// Some loaded documents have a root element before the body is available.
			for (const element of document.querySelectorAll(candidateSelector))
				scan(element);
		}
		const text = textParts.join(" ").trim();
		const words = {
			plan: "plans?|tiers?|tarifs?|plany?|taryf[ay]|pakiety?|tarife?|tarifstufe",
			subscription:
				"subscriptions?|subskrypcj[aei]|abonament(?:y|u)?|abonnement(?:s)?|abos?",
			renew:
				"renews?|renewals?|renewed|odnowieni[ae]|odnawia|verlängerung|verlängert",
			billing: "billing|rozliczeni[ea]|abrechnung(?:sdatum)?",
			invoice: "invoices?|faktur[ayę]|rechnung(?:en)?",
			credit:
				"credits?|balances?|tokens?|allowances?|guthaben|kontostand|saldo|kredyt(?:y|ów)?|środki",
			usage: "usage|spend(?:ing)?|użycie|zużycie|nutzung|verbrauch",
			...(invoices
				? {
						receipt: "receipts?|paragon(?:y|ów)?|beleg(?:e)?|quittung(?:en)?",
						history:
							"history|payments?|historia|płatności|verlauf|zahlungen|zahlungsverlauf|abrechnungsverlauf",
						download: "download(?:s)?|pobierz|herunterladen|herunterladung",
						statement: "statements?|wyciąg(?:i|ów)?|kontoauszug|kontoauszüge",
					}
				: {}),
			login:
				"log[ -]?in|sign[ -]?in|zaloguj(?: się)?|logowanie|anmelden|anmeldung|einloggen",
		};
		const familyPattern = (family, flags) =>
			new RegExp(`(?<![\\p{L}\\p{N}])(?:${family})(?![\\p{L}\\p{N}])`, flags);
		const keyword_counts = Object.fromEntries(
			Object.entries(words).map(([name, family]) => [
				name,
				[...text.matchAll(familyPattern(family, "giu"))].length,
			]),
		);
		const password = inlineLogin || (editablePassword && !signedIn);
		const diagnostics = {
			keyword_counts,
			main_empty: mainFound ? !mainNonempty : !text,
			text_length_bucket: !text
				? "empty"
				: text.length <= 500
					? "short"
					: text.length <= 5000
						? "medium"
						: "long",
			login_form: password || loginForm,
			login_chrome_only:
				Boolean(keyword_counts.login) &&
				!familyPattern(words.login, "iu").test(outsideChrome.join(" ")),
		};
		if (sampleLabels) {
			const families = invoices
				? ["invoice", "billing", "receipt", "history", "download", "statement"]
				: operation === "credits"
					? ["credit", "usage", "billing"]
					: ["plan", "subscription", "renew", "billing"];
			diagnostics.labels = labelSamples(
				sampleNodes,
				heading,
				familyPattern(families.map((key) => words[key]).join("|"), "iu"),
			);
		}
		const login =
			authRoute ||
			page_relation === "other_host" ||
			(!invoices && hasLoginHeading) ||
			inlineLogin ||
			(password && Boolean(keyword_counts.login));
		if (invoices) {
			diagnostics.structures = {
				table: nodes.some((node) =>
					node.matches('table,[role="table"],[role="grid"]'),
				),
				definition_list: nodes.some((node) => node.matches("dl")),
				card: nodes.some((node) => node.matches(invoiceCards)),
				iframe: nodes.some((node) => node.matches("iframe")),
				shadow_root: hasShadow,
			};
			return inspectInvoices(nodes, heading, diagnostics, login);
		}
		const pairs = [];
		const pairKeys = new Set();
		const labelKey = (value) =>
			value?.trim().toLowerCase().replace(/\s+/gu, " ") || "";
		function add(label, value) {
			value = safeValue(value);
			if (!knownLabels.has(label) || !value || knownLabels.has(labelKey(value)))
				return;
			const key = label + "\u0000" + value;
			if (pairs.length >= 100 || pairKeys.has(key)) return;
			pairKeys.add(key);
			pairs.push({ label, value });
		}
		function separated(value) {
			const split = value.indexOf(":");
			if (split >= 0)
				add(labelKey(value.slice(0, split)), value.slice(split + 1));
		}
		function after(element) {
			const sibling =
				element.nextElementSibling ||
				(element.parentElement?.childElementCount === 1 &&
					element.parentElement.nextElementSibling);
			if (!sibling || sibling.matches('th,[role="columnheader"]')) return "";
			return safeText(sibling);
		}
		const rows = new Set();
		const headings = [];
		const shortNames = [];
		const offer =
			/^(?:(?:choose|select|start|try|buy|get|upgrade) .*\b(?:plan|trial)\b|(?:get started|buy now|subscribe now|upgrade to)\b)/i;
		let offers = 0;
		for (const element of nodes) {
			const value = safeText(element);
			if (element.matches(heading) && value) headings.push({ element, value });
			if (element.matches("strong,b,p,span") && value)
				shortNames.push({ element, value });
			if (element.matches('a,button,[role="button"]') && offer.test(value))
				offers++;
			if (element.matches('th,[role="columnheader"]')) {
				const row = element.closest('tr,[role="row"]');
				if (row) rows.add(row);
			}
			separated(value);
			const key = labelKey(value);
			if (knownLabels.has(key)) add(key, after(element));
			for (const attribute of ["aria-label", "data-label", "data-testid"]) {
				const label = safeValue(element.getAttribute(attribute));
				if (!label) continue;
				separated(label);
				let token = labelKey(label);
				if (attribute === "data-testid") {
					token = token.replace(/[-_]+/g, " ");
					if (!knownLabels.has(token))
						token = token
							.replace(/^(?:billing|subscription|account) /, "")
							.replace(/ (?:value|label)$/, "");
				}
				if (knownLabels.has(token))
					add(token, key === token || !value ? after(element) : value);
			}
			const own = labelKey(
				Array.from(element.childNodes)
					.filter((child) => child.nodeType === 3)
					.map((child) => child.nodeValue)
					.join(" "),
			);
			if (key !== own && knownLabels.has(own)) {
				const children = Array.from(element.children)
					.map((child) => safeText(child))
					.filter(Boolean);
				if (children.length === 1) add(own, children[0]);
			}
			const sentence =
				/^(?:(?:you are|you['’]re) on (?:the )?(.+?) (?:plan|tier)|korzystasz z planu (.+?)|(?:du (?:bist im|nutzt den)|sie nutzen den) (.+?) tarif)[.!]?$/iu.exec(
					value,
				);
			if (sentence)
				add("current plan", sentence[1] ?? sentence[2] ?? sentence[3]);
		}
		const selected =
			/^(?:current|active|current plan|active plan|obecny|aktualny|aktywny|aktuell|aktiv)$/iu;
		const planHeading =
			/^(?:(.+?) (?:plan|tier|tarif)|(?:plan|pakiet|tarif) (.+))$/iu;
		const planKind =
			/^(?:free (?:plan|tier)|pay[ -]as[ -]you[ -]go|usage[ -]based(?: (?:plan|tier|billing))?|darmowy plan|plan bezpłatny|płać za użycie|rozliczenie za zużycie|kostenloser tarif|nutzungsbasiert|verbrauchsabhängig|nach verbrauch)$/iu;
		const status =
			/^(?:active|trialing|past due|cancel(?:ed|led)|aktiv|testphase|gekündigt|überfällig|aktywn[ay]|anulowan[ay])$/iu;
		const planCard =
			/(?:^|[-_\s])(?:plan|tier|subscription|tarif)[-_\s](?:card|summary|details)(?:$|[-_\s])/iu;
		for (const { element, value } of [...headings, ...shortNames]) {
			if (knownLabels.has(labelKey(value))) continue;
			const plan = planHeading.exec(value);
			const explicitName = planKind.test(value)
				? value
				: (plan?.[1] ?? plan?.[2]);
			for (const scope of [
				element.parentElement,
				element.parentElement?.parentElement,
			]) {
				if (!scope || scope.matches('body,main,[role="main"]')) break;
				const semanticallyPlan = planCard.test(
					[
						scope.id,
						scope.getAttribute("class"),
						scope.getAttribute("data-testid"),
					].join(" "),
				);
				if (!explicitName && !(semanticallyPlan && element.matches(heading)))
					continue;
				const localHeadings = scope.querySelectorAll(heading);
				if (localHeadings.length > (element.matches(heading) ? 1 : 0)) continue;
				const children = [
					...scope.children,
					...Array.from(scope.children).flatMap((child) =>
						Array.from(child.children),
					),
				];
				const badge = children
					.map((child) => safeText(child))
					.find(
						(candidate) => selected.test(candidate) || status.test(candidate),
					);
				if (!badge) continue;
				add("current plan", explicitName || value);
				if (status.test(badge)) add("subscription status", badge);
				break;
			}
		}
		for (const row of rows) {
			const columns = Array.from(row.children);
			if (!columns.every((cell) => cell.matches('th,[role="columnheader"]')))
				continue;
			const table = row.closest('table,[role="table"],[role="grid"]');
			const candidates = Array.from(
				table?.querySelectorAll('tr,[role="row"]') ?? [],
			).filter((candidate) =>
				Array.from(candidate.children).some((cell) =>
					cell.matches('td,[role="cell"]'),
				),
			);
			const current = candidates.filter((candidate) =>
				Array.from(candidate.children).some((cell) =>
					selected.test(safeText(cell)),
				),
			);
			const choices = current.length ? current : candidates;
			if (
				choices.length === 1 &&
				choices[0].childElementCount === columns.length
			) {
				columns.forEach((column, index) =>
					add(labelKey(safeText(column)), safeText(choices[0].children[index])),
				);
			}
		}
		const pricingPath = /(?:^|\/)(?:pricing|plans|preise|cennik)(?:\/|$)/i;
		const planHeadings = headings.filter(
			({ value }) =>
				!knownLabels.has(labelKey(value)) &&
				(planHeading.test(value) || planKind.test(value)),
		);
		const comparison =
			pricingPath.test(location.pathname) ||
			offers >= 2 ||
			new Set(planHeadings.map(({ value }) => labelKey(value))).size > 1 ||
			headings.some(({ value }) =>
				/^(?:pricing|plans and pricing|compare plans|choose (?:a|your) plan|cennik|preise)\b/iu.test(
					value,
				),
			);
		if (!comparison) {
			const periods =
				/^(?:monthly|annual(?:ly)?|yearly|miesięczni[ey]|roczni[ey]|monatlich|jährlich)$/iu;
			for (const element of nodes) {
				if (element.matches(selection)) {
					const value = safeText(element);
					if (periods.test(value)) add("billing cycle", value);
				}
			}
			const kinds = headings.filter(({ value }) => planKind.test(value));
			const context = headings.some(({ value }) =>
				/^(?:your subscription|current plan|subscription details|twój plan|ihr abonnement)$/iu.test(
					value,
				),
			);
			if (kinds.length === 1 && context) add("current plan", kinds[0].value);
		}
		const unscopedPlan =
			/^(?:plan|tier|subscription|tarif|pakiet|subskrypcja)$/iu;
		const billingPeriod =
			/(?:cycle|period|billing frequency|zykl(?:us)?|zeitraum|cykl|okres)/iu;
		return {
			state: "ready",
			origin,
			page_relation,
			authRoute,
			diagnostics,
			login,
			pairs: comparison
				? pairs.filter(
						({ label }) =>
							!(unscopedPlan.test(label) || billingPeriod.test(label)),
					)
				: pairs,
		};
	}

	function labelSamples(nodes, heading, keyword) {
		const inline = "span,strong,b,em,i,small,abbr,time,s,mark,sub,sup,a,label";
		const containers = [
			["button", 'button,[role="button"]'],
			["link", 'a,[role="link"]'],
			["heading", heading],
			["table", 'table,[role="table"],[role="grid"],tr,[role="row"]'],
			["definition_list", "dl,dt,dd"],
			["nav", 'nav,[role="navigation"]'],
			["header", 'header,[role="banner"]'],
			["footer", 'footer,[role="contentinfo"]'],
			["form", 'form,[role="form"]'],
			["card_section", 'article,section,[role="region"],' + invoiceCards],
		];
		const months =
			"jan(?:uary|uar|uari|vier)?|feb(?:ruary|ruar)?|mar(?:ch|ca|zec)?|apr(?:il)?|may|jun(?:e|i)?|jul(?:y|i)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|märz|maerz|mai|oktober|dezember|stycznia|styczeń|lutego|luty|kwietnia|kwiecień|maja|maj|czerwca|czerwiec|lipca|lipiec|sierpnia|sierpień|września|wrzesień|października|październik|listopada|listopad|grudnia|grudzień";
		const datePattern = `(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}(?:[T ]\\d{1,2}:\\d{2}(?::\\d{2})?(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?)?|\\d{1,2}[./]\\d{1,2}[./]\\d{4}|(?:${months}) \\d{1,2}(?:st|nd|rd|th)?,? \\d{4}|\\d{1,2}(?:st|nd|rd|th|\\.)? (?:${months}),? \\d{4})(?:(?:,? \\d{1,2}:\\d{2}(?::\\d{2})?)(?: (?:am|pm))?(?: (?:gmt|utc)(?:[+-]\\d{1,2}(?::\\d{2})?)?)?| r\\.)?`;
		const currency =
			"(?:[Uu][Ss]\\$|[Cc][Aa]\\$|[Aa][Uu]\\$|[$€£¥]|[Zz][Łł]|[A-Z]{3}|usd|eur|pln|gbp|cad|aud|chf|jpy|cny|sek|nok|dkk)";
		const currencyWord =
			/(?:[$€£¥]|(?<!\p{L})(?:zł|usd|eur|pln|gbp|cad|aud|chf|jpy|cny|sek|nok|dkk)(?!\p{L}))/iu;
		const digits = "[+-]? *[0-9](?:[.,]*[0-9]| (?=\\d{3}(?!\\d)))*";
		const amount = new RegExp(
			`(?<![\\p{L}\\p{N}])(?:${currency} *${digits}|${digits} *${currency})(?![\\p{L}\\p{N}])`,
			"gu",
		);
		const date = new RegExp(
			`(?<![\\p{L}\\p{N}])${datePattern}(?![\\p{L}\\p{N}])`,
			"giu",
		);
		const wholeDate = new RegExp(`^(?:${datePattern})$`, "iu");
		const wholeAmount = new RegExp(
			`^(?:${currency} *${digits}|${digits} *${currency})$`,
			"u",
		);
		const bucket = (n) =>
			!n ? "empty" : n <= 16 ? "short" : n <= 80 ? "medium" : "long";
		const inlineDisplay = (element) => {
			const display =
				element.ownerDocument?.defaultView?.getComputedStyle(element).display;
			return display
				? display.startsWith("inline") || display === "contents"
				: element.matches(inline);
		};
		function textOf(element, own, limit) {
			let text = "";
			let budget = 100;
			function visit(node) {
				if (--budget < 0 || text.length > limit) return;
				if (node.nodeType === 3) {
					text += " " + node.nodeValue.slice(0, limit + 1);
				} else if (
					node.nodeType === 1 &&
					(node === element || !own || inlineDisplay(node)) &&
					!privateLooking(node) &&
					visible(node) &&
					!node.matches('[aria-hidden="true"],script,style,template,noscript')
				) {
					for (const child of node.childNodes) {
						visit(child);
						if (budget < 0 || text.length > limit) break;
					}
				}
			}
			if (element) visit(element);
			return text.replace(/\s+/gu, " ").trim().normalize("NFC");
		}
		function mask(value, limit) {
			return value
				.replace(/\p{Cf}/gu, "")
				.replace(/[<>\p{C}]/gu, " ")
				.replace(
					/(?:[a-z][a-z0-9+.-]*:\/\/|(?:mailto|tel|data|blob|urn|javascript):)[^\s<>]+/giu,
					"<url>",
				)
				.replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+/gu, "<email>")
				.replace(
					/(?<![\p{L}\p{N}])(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|(?:\.{1,2}|#)?\/|[a-z][a-z0-9._-]*\/|\?(?=[^\s<>]*=))[^\s<>]*/giu,
					"<url>",
				)
				.replace(/[^\s<>]+/gu, (run) => {
					if (
						wholeDate.test(run) ||
						wholeAmount.test(
							run.replace(/\/(?:month|mo|year|yr|week|wk|day)$/iu, ""),
						) ||
						/^\p{Nd}+$/u.test(run)
					)
						return run;
					return run.length >= 16 ||
						(run.length >= 8 && /\p{L}/u.test(run) && /\p{Nd}/u.test(run))
						? "<token>"
						: run;
				})
				.replace(date, "<date>")
				.replace(amount, "<amount>")
				.replace(/\p{Nd}+/gu, "#")
				.replace(/[\/@]/gu, " ")
				.replace(/\s+/gu, " ")
				.trim()
				.slice(0, limit)
				.replace(/<[^>]*$/u, "")
				.trimEnd();
		}
		const qualifier =
			/^(?:active|are|billing|contact|current|date|details|download|history|inspect|key|limit|monthly|number|options|packs|reached|review|sent|settings|status|total|workspace|yearly|#|<(?:amount|date|email|token|url)>)[.:]?$/iu;
		function shortPhrase(value) {
			const match = keyword.exec(value);
			if (!match) return "";
			const previous = value.slice(0, match.index).trim().split(/\s+/u).at(-1);
			const prefix = qualifier.test(previous ?? "") ? [previous] : [];
			const tail = /^(:)?\s+(.+)$/u.exec(
				value.slice(match.index + match[0].length),
			);
			const suffix = [];
			for (const word of tail?.[2].split(/\s+/u).slice(0, 3 - prefix.length) ??
				[]) {
				if (!qualifier.test(word)) break;
				suffix.push(word);
			}
			return [
				...prefix,
				match[0] + (tail?.[1] && suffix.length ? ":" : ""),
				...suffix,
			].join(" ");
		}
		function shape(element) {
			if (!element) return null;
			const text = textOf(element, false, 4096);
			return {
				length_bucket: bucket(text.length),
				word_count: text ? text.split(/\s+/u).length : 0,
				has_digit: /\p{Nd}/u.test(text),
				has_currency: Boolean(text.match(amount)) || currencyWord.test(text),
				date_like: Boolean(text.match(date)),
				all_caps: /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text),
			};
		}
		const labels = new Map();
		const values = new Set();
		const cell = 'td,[role="cell"]';
		const header = 'th,[role="columnheader"]';
		const column = cell + "," + header + ',[role="rowheader"]';
		const table = 'table,[role="table"],[role="grid"]';
		const tableHeaders = new Map();
		function dataCell(item) {
			if (!item.matches(cell)) return false;
			const owner = item.closest(table);
			if (owner && !tableHeaders.has(owner)) {
				tableHeaders.set(
					owner,
					owner.querySelectorAll('th,[role="columnheader"],[role="rowheader"]')
						.length > 0,
				);
			}
			return (
				tableHeaders.get(owner) ||
				item.previousElementSibling?.matches(column) ||
				!item.nextElementSibling?.matches(column)
			);
		}
		function leafLike(element) {
			return Boolean(
				element &&
					visible(element) &&
					!element.matches(heading + ",table,ul,ol,dl") &&
					element.children.length < 3 &&
					textOf(element, false, 80).length <= 80 &&
					![...element.children].some(
						(child) => !inlineDisplay(child) || !leafLike(child),
					),
			);
		}
		function isValue(element) {
			for (
				let item = element;
				item;
				item = item.parentElement ?? item.getRootNode?.().host
			) {
				if (
					values.has(item) ||
					item.matches("dd,[data-value]") ||
					dataCell(item)
				)
					return true;
				if (item.matches(header)) continue;
				const siblings = item.parentElement?.children;
				if (
					siblings?.length === 2 &&
					item === siblings[1] &&
					!siblings[0].matches(heading + ',a,button,[role="tab"]') &&
					leafLike(siblings[0]) &&
					leafLike(item)
				)
					return true;
			}
			return false;
		}
		function containerKind(element) {
			for (
				let item = element;
				item;
				item = item.parentElement ?? item.getRootNode?.().host
			) {
				const nearest = containers.find(([, selector]) =>
					item.matches(selector),
				);
				if (nearest) return nearest[0];
			}
			return "other";
		}
		for (const [element, preceding] of nodes) {
			if (labels.size >= 40) break;
			if (isValue(element)) continue;
			const text = textOf(element, true, 80);
			if (!text || text.length > 80 || !keyword.test(text)) continue;
			const own = [...element.childNodes]
				.filter((node) => node.nodeType === 3)
				.map((node) => node.nodeValue)
				.join(" ")
				.trim();
			const semantic = element.matches("a,button,dt,td,th,label," + heading);
			const inlineChildren = [...element.children].filter(inlineDisplay);
			if (
				!own &&
				(inlineChildren.length >= 2 ||
					(!semantic &&
						inlineChildren.some((child) => textOf(child, true, 80) === text)))
			)
				continue;
			const masked = mask(text, 80)
				.split(/:|\s+[-‐-―−]\s+/u, 1)[0]
				.trim();
			// Only header-like elements keep their whole text; prose anywhere else is cut to a short phrase.
			const label = element.matches('dt,th,[role="columnheader"],label,button')
				? masked
				: shortPhrase(masked);
			const next = element.nextElementSibling;
			const paired =
				!element.matches(heading) &&
				(element.matches("dt," + column) ||
					element.parentElement?.children.length === 2);
			const adjacent =
				paired && leafLike(next) && !next.matches(header) ? next : null;
			if (adjacent) values.add(adjacent);
			if (!label || labels.has(label)) continue;
			const role = element.getAttribute("role")?.trim().split(/\s+/u)[0];
			const tag = element.localName?.toLowerCase();
			const headingText =
				preceding &&
				preceding !== element.closest(heading) &&
				!isValue(preceding)
					? textOf(preceding, true, 120)
					: "";
			labels.set(label, {
				label,
				tag: /^[a-z][a-z0-9-]{0,62}$/u.test(tag ?? "") ? tag : "other",
				role: /^[a-z][a-z-]{0,31}$/u.test(role ?? "") ? role : null,
				container: containerKind(element),
				heading:
					shortPhrase(mask(headingText, 60).split(/\s+[-‐-―−]\s+/u, 1)[0]) ||
					null,
				adjacent: shape(adjacent),
			});
		}
		return [...labels.values()];
	}

	function inspectInvoices(nodes, heading, diagnostics, login) {
		const key = (value) =>
			(value ?? "").trim().toLowerCase().replace(/\s+/gu, " ").normalize("NFC");
		const history =
			/^(?:invoices|invoice history|billing history|payment history|receipts|statements|past invoices|faktury|historia faktur|historia rozliczeń|historia płatności|paragony|wyciągi|rechnungen|rechnungshistorie|abrechnungsverlauf|zahlungsverlauf|belege|quittungen|kontoauszüge|frühere rechnungen)$/u;
		const tabs =
			/^(?:invoices|invoice history|billing history|payment history|receipts|faktury|historia faktur|historia rozliczeń|historia płatności|paragony|rechnungen|rechnungshistorie|abrechnungsverlauf|zahlungsverlauf|belege|quittungen)$/u;
		const documentWord =
			/(?<![\p{L}\p{N}])(?:invoices?|receipts?|statements?|faktur\p{L}*|paragon\p{L}*|wyciąg\p{L}*|rechnung\p{L}*|beleg\p{L}*|quittung\p{L}*|kontoausz\p{L}*)(?![\p{L}\p{N}])/u;
		const excluded =
			/(?<![\p{L}\p{N}])(?:pricing|usage|cost breakdown|api keys|projects|subscriptions?|payment methods|cennik|zużycie|wykorzystanie|zestawienie kosztów|klucze api|projekty|subskrypcje|metody płatności|preise|nutzung|verbrauch|kostenaufschlüsselung|api[- ]schlüssel|projekte|abonnements?|zahlungsmethoden)(?![\p{L}\p{N}])/u;
		const preview =
			/(?<![\p{L}\p{N}])(?:(?:next|upcoming|estimated|projected)(?: (?:next|monthly))? (?:invoice|bill|payment(?! attempts?\b)|charges?)|(?:następn\p{L}*|nadchodząc\p{L}*|szacowan\p{L}*|prognozowan\p{L}*) (?:faktur\p{L}*|rachun\p{L}*|płatno\p{L}*|opłat\p{L}*)|(?:nächst\p{L}*|kommend\p{L}*|geschätzt\p{L}*|voraussichtlich\p{L}*) (?:rechnung\p{L}*|zahlung\p{L}*|gebühr\p{L}*|kosten))(?![\p{L}\p{N}])/u;
		const denied =
			/(?<![\p{L}\p{N}])(?:upgrade|change plan|cancel|delete|remove|pay(?: now)?|buy|purchase|subscribe|add funds|top up|add credits|new key|revoke|sign out|opłać(?: teraz)?|zapłać(?: teraz)?|doładuj|zmień plan|ulepsz|subskrybuj|kup|anuluj|usuń|wyloguj|(?:jetzt )?bezahlen|zahlen|aufladen|tarif (?:ändern|wechseln)|upgraden|abonnieren|entfernen|kaufen|kündigen|löschen|abmelden)(?![\p{L}\p{N}])/u;
		const actions = 'a,button,[role="button"],[role="tab"],[role="link"]';
		const rowSelector = 'tr,[role="row"],dl,' + invoiceCards;
		const startsWithDate = /^(?:\d{4}[-/]|\d{1,2}[./ ]|[a-z]{3,9} \d)/iu;
		const parent = (element) =>
			element.parentElement ?? element.getRootNode?.().host;
		const disabled = (element) =>
			element.matches(':disabled,[aria-disabled="true"],[inert]');
		function name(element, textFallback = true) {
			const ids =
				element.getAttribute("aria-labelledby")?.trim().split(/\s+/u) ?? [];
			const references = element.getRootNode?.();
			const named = ids
				.map((id) =>
					safeText(
						(references?.getElementById
							? references
							: element.ownerDocument
						)?.getElementById?.(id),
					),
				)
				.filter(Boolean)
				.join(" ");
			return key(
				named ||
					element.getAttribute("aria-label") ||
					(textFallback && safeText(element)) ||
					element.getAttribute("title"),
			);
		}
		function urlFor(element, value) {
			if (!value) return null;
			try {
				const url = new URL(value, element.baseURI ?? location.href);
				if (
					url.protocol === "https:" &&
					!url.username &&
					!url.password &&
					url.href.length <= 2048
				)
					return url;
			} catch {
				/* Invalid references are not targets. */
			}
			return null;
		}
		const documentPath =
			/\.(?:pdf|docx?|xlsx?|csv|zip|json|xml|txt|rtf|odt|pptx?|gz)\/?$/iu;
		function fragmentLink(element) {
			const target = urlFor(element, element.getAttribute("href"));
			if (
				!(
					target?.origin === origin &&
					target.pathname === location.pathname &&
					target.search === location.search &&
					target.hash &&
					!documentPath.test(target.pathname) &&
					(!element.getAttribute("target") ||
						element.getAttribute("target") === "_self")
				)
			)
				return false;
			try {
				return !denied.test(
					key(decodeURIComponent(target.hash).replace(/[-_/]+/g, " ")),
				);
			} catch {
				return false;
			}
		}
		function navigation(element) {
			const role = key(element.getAttribute("role"));
			const link = element.matches('a,[role="link"]');
			const control =
				role === "tab" ||
				((!role || role === "button") && element.matches("button"));
			if (
				!(control || (link && (!role || role === "link"))) ||
				!tabs.test(name(element)) ||
				element.matches(
					'[aria-selected="true"],[aria-current],[aria-checked],[aria-pressed],[aria-haspopup]',
				) ||
				element.form ||
				element.getAttribute("form") !== null ||
				/^(?:submit|reset)$/iu.test(element.getAttribute("type") ?? "")
			)
				return false;
			for (let item = element; item; item = parent(item)) {
				const identity = [
					"id",
					"class",
					"data-testid",
					"data-action",
					"data-href",
					"data-url",
					"action",
					"href",
					"aria-label",
					"title",
				]
					.map((attr) => item.getAttribute(attr))
					.join(" ");
				const text =
					item === element
						? safeText(item)
						: [...item.childNodes]
								.filter((node) => node.nodeType === 3)
								.map((node) => node.nodeValue)
								.join(" ");
				// A short standalone label can name a whole control group.
				const groupLabel =
					item === element ||
					item.matches('main,body,nav,[role="main"],[role="tablist"]')
						? ""
						: [...item.children]
								.filter(
									(child) =>
										child.matches('span,label,p,strong,b,[role="heading"]') &&
										!child.querySelectorAll(actions).length,
								)
								.map((child) => safeText(child))
								.join(" ");
				if (
					item.matches(
						"form,label,summary,[onclick],[download],[formaction]",
					) ||
					(item.matches('a[href],[role="link"]') && !fragmentLink(item)) ||
					disabled(item) ||
					!visible(item) ||
					denied.test(
						key(
							identity
								.replace(/([a-z])([A-Z])/g, "$1 $2")
								.replace(/[-_/]+/g, " "),
						),
					) ||
					denied.test(name(item, false)) ||
					denied.test(key(text)) ||
					denied.test(key(groupLabel))
				)
					return false;
			}
			return !link || fragmentLink(element);
		}
		function context(row) {
			function verdict(headingText) {
				const label = key(headingText);
				if (
					preview.test(label) ||
					(excluded.test(label) && !documentWord.test(label))
				) {
					return { history: false, excluded: true };
				}
				if (history.test(label)) return { history: true, excluded: false };
				return null;
			}
			for (const local of row.querySelectorAll(heading)) {
				const result = verdict(safeText(local));
				if (result) return result;
			}
			// Only a labelled region names a section; a row's or wrapper's label must not hide a nearer heading.
			const region =
				'section,[role="region"],[role="tabpanel"],main,[role="main"],aside,[role="complementary"],[role="form"],[role="search"]';
			for (let item = row; item && !item.matches("body"); item = parent(item)) {
				const labelled =
					item !== row && item.matches(region)
						? verdict(item.getAttribute("aria-label"))
						: null;
				if (labelled) return labelled;
				let prior = item.previousElementSibling;
				for (
					let i = 0;
					prior && i < 12;
					i++, prior = prior.previousElementSibling
				) {
					if (!prior.matches(heading)) continue;
					const result = verdict(safeText(prior));
					if (result) return result;
					break;
				}
			}
			const segment = location.pathname
				.split("/")
				.filter(Boolean)
				.at(-1)
				?.replace(/[-_]+/g, " ");
			return verdict(segment) ?? { history: false, excluded: false };
		}
		const dateFragment =
			/(?:\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{4}\b|\b(?:\d{1,2} \p{L}{3,15}|\p{L}{3,15} \d{1,2}),? \d{4}\b)/gu;
		const outsideRow = 'body,main,[role="main"],section,nav,header,footer';
		function plainRow(action) {
			for (
				let item = action, level = 0;
				item && level <= 3;
				item = parent(item), level++
			) {
				if (item.matches(outsideRow)) break;
				const dates = safeText(item).match(dateFragment)?.length ?? 0;
				if (dates > 1) break;
				if (dates === 1 && item.children.length >= 2) return item;
			}
			return null;
		}
		const headers = new Map();
		function fields(row, action) {
			const table = row.closest('table,[role="table"],[role="grid"]');
			if (table) {
				if (!headers.has(table)) {
					headers.set(
						table,
						[...table.querySelectorAll('tr,[role="row"]')].find(
							(item) =>
								item.children.length &&
								[...item.children].every((cell) =>
									cell.matches('th,[role="columnheader"]'),
								),
						),
					);
				}
				const header = headers.get(table);
				return [...row.children]
					.slice(0, 24)
					.map((cell, index) => [
						cell.getAttribute("data-label") ??
							safeText(header?.children[index]),
						safeText(cell),
					]);
			}
			const labels = [];
			if (row.matches("dd"))
				labels.push(["date", safeText(row.previousElementSibling)]);
			const visit = (item, depth) => {
				if (
					labels.length >= 40 ||
					depth > 3 ||
					!visible(item) ||
					privateLooking(item)
				)
					return;
				if (item.matches(actions)) {
					if (item === action)
						for (const child of item.children) visit(child, depth + 1);
					return;
				}
				const value = safeText(item);
				if (item !== row && item.matches("dd")) return;
				if (item.matches("dt")) {
					const next = item.nextElementSibling;
					if (next?.matches("dd")) labels.push([value, safeText(next)]);
					return;
				}
				const label =
					item.getAttribute("data-label") ?? item.getAttribute("aria-label");
				const datetime = item.matches("time")
					? safeValue(item.getAttribute("datetime"))
					: "";
				if (label || datetime)
					labels.push([label || "date", datetime || value]);
				else if (value) {
					if (item.children.length === 2) {
						labels.push([
							safeText(item.children[0]),
							safeText(item.children[1]),
						]);
					}
					labels.push(["", value]);
				}
				for (const child of item.children) visit(child, depth + 1);
			};
			visit(row, 0);
			return labels;
		}
		const links = [];
		const rowIds = new Map();
		const elements = nodes.filter((node) => node.matches(actions));
		for (const element of elements) {
			if (links.length >= 150) break;
			const label = name(element);
			if (denied.test(label) || disabled(element)) continue;
			const caption =
				/^(?:download|view|open|pobierz|zobacz|otwórz|herunterladen|anzeigen|öffnen|rechnung anzeigen|rechnung herunterladen)(?:$| )/u.test(
					label,
				);
			const href =
				element.getAttribute("href") ??
				(caption
					? (element.getAttribute("data-href") ??
						element.getAttribute("data-url"))
					: null);
			const url = urlFor(element, href);
			if (
				href &&
				(!url ||
					!(
						approved.includes(url.origin) ||
						providerOrigins.includes(url.origin)
					))
			)
				continue;
			if (!href && !(caption && element.matches('button,[role="button"]')))
				continue;
			const definition = element.closest("dd");
			const term = definition?.previousElementSibling;
			const row =
				term?.matches("dt") && startsWithDate.test(safeText(term))
					? definition
					: (element.closest(rowSelector) ?? plainRow(element));
			if (!row || row.matches(outsideRow)) continue;
			const scope = context(row);
			if (scope.excluded) continue;
			const documentControl =
				/(?<![\p{L}])(?:invoices?|receipts?|faktur\p{L}*|paragon\p{L}*|rechnung\p{L}*|beleg\p{L}*|quittung\p{L}*)(?![\p{L}])/u.test(
					label,
				);
			if (!url && !(scope.history || documentControl)) continue;
			const entries = [...fields(row, element), ["", safeText(element)]];
			if (
				preview.test(key(safeText(row))) ||
				entries.some(([, value]) => preview.test(key(value)))
			)
				continue;
			if (!rowIds.has(row)) rowIds.set(row, rowIds.size);
			links.push({
				href: url?.href,
				row: rowIds.get(row),
				fields: entries,
				caption,
				history: scope.history,
			});
		}
		const tab =
			followTabs &&
			!login &&
			elements.find(
				(element) => element.ownerDocument === document && navigation(element),
			);
		if (activate && tab) tab.click();
		return {
			state: "ready",
			origin,
			page_relation,
			authRoute,
			path: location.pathname,
			links,
			diagnostics,
			login,
			tab: Boolean(tab),
		};
	}
}

export async function inspectRegisteredPage(
	browser,
	args,
	operation,
	{
		providerOrigins = [],
		labels = [],
		ready = (snapshot) => snapshot.pairs?.length > 0,
	} = {},
) {
	const { page, approved } = registeredTarget(args);
	try {
		await browser.goto(page.href);
	} catch {
		throw new CliError(
			"NAVIGATION",
			"Could not open the registered service page.",
		);
	}
	let state;
	try {
		const input = {
			approved,
			operation,
			providerOrigins,
			labels,
			followTabs: args["follow-tabs"] === "true",
			requested: { host: page.host, path: page.pathname },
		};
		state = await browser.evaluate(inspectPage, input);
		const billing = operation !== "keys-page";
		const hasEvidence = (result) =>
			result?.state === "ready" && ready({ ...result, approved });
		let activated = false;
		for (
			let attempt = 0;
			billing &&
			attempt <= 6 &&
			(state?.state === "ready" || state?.state === "redirect") &&
			!hasEvidence(state);
			attempt++
		) {
			if (
				state.login &&
				!state.authRoute &&
				state.page_relation !== "other_host"
			)
				break;
			if (operation === "invoices" && !activated && state.tab) {
				activated = true;
				await browser.evaluate(inspectPage, { ...input, activate: true });
				state = await browser.evaluate(inspectPage, input);
				if (hasEvidence(state) || state?.state === "blocked") break;
			}
			if (attempt === 6 || typeof browser.wait !== "function") break;
			await browser.wait({ time: 0.3 });
			state = await browser.evaluate(inspectPage, input);
		}
		if (
			billing &&
			state?.state === "ready" &&
			!hasEvidence(state) &&
			!state.login
		) {
			state = await browser.evaluate(inspectPage, {
				...input,
				sampleLabels: true,
			});
		}
		if (
			billing &&
			(state?.state === "redirect" || (state?.login && !hasEvidence(state)))
		) {
			return { state: "login_required", page_relation: state.page_relation };
		}
	} catch {
		throw new CommandExecutionError(
			"Could not inspect the registered service page.",
		);
	}
	if (state?.state === "login_required") return state;
	if (
		state?.state === "blocked" ||
		(state?.state === "ready" && !approved.includes(state.origin))
	) {
		if (operation !== "keys-page" && args.observation === "true") {
			return { state: "blocked", page_relation: state.page_relation };
		}
		throw new CliError(
			"NAVIGATION",
			"The service page redirected outside its registered origins.",
		);
	}
	if (state?.state !== "ready") {
		throw new CliError(
			"BAD_OUTPUT",
			"The service page returned an invalid observation.",
		);
	}
	return { ...state, approved };
}

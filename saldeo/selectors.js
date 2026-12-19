// this_file: saldeo/selectors.js
const origin = "https://saldeo.brainshare.pl";

export const SALDEO = {
	origin,
	domain: new URL(origin).hostname,
	contractorsUrl: `${origin}/firma/kontrahenci/lista-kontrahentow.hta`,
	contractorAddPath: "/firma/kontrahenci/dodaj-kontrahenta.hta",
	contractorDetailsPath: "/firma/kontrahenci/detale-kontrahenta.hta",
	documentsUrl: `${origin}/firma/dokumenty/lista-dokumentow.hta?restore=true`,
	documentEditPath: "/firma/edytuj-dokument.jsf",
	// the document search page lists the whole archive (the document list above
	// shows only documents still in progress); each row links its details page.
	documentSearchUrl: `${origin}/firma/dokumenty/wyszukaj-dokument.hta`,
	documentDetailsPath: "/firma/dokumenty/detale-dokumentu.hta",
	automationUrl: `${origin}/firma/konto/ustawienia-konta.hta?tab=automatyzacja`,
	salesInvoicesUrl: `${origin}/firma/faktury/lista-faktur.hta`,
	statementsUrl: `${origin}/firma/lista-wyciagow.htm`,
	transactionsUrl: `${origin}/firma/transakcje/lista-transakcji-bankowych.hta`,
	cashDocumentsUrl: `${origin}/firma/lista-dokumentow-kasowych.htm`,
	tasksUrl: `${origin}/firma/zadania/lista-zadan.hta`,
	financialResultsUrl: `${origin}/firma/podsumowanie/lista-wynikow-finansowych.hta`,
};

// Sales invoice list filters as linked from the Saldeo menu (?type=…).
export const SALES_INVOICE_TYPES = {
	all: null,
	invoice: "F",
	advance: "Z",
	correction: "K",
	"advance-correction": "KZ",
	proforma: "P",
};

// Generic list markup: Material tables on .hta pages, plain tables on legacy .htm pages.
export const TABLES = {
	table: 'table, mat-table, [role="table"], [qa-id="table"]',
	rows: 'tr, mat-row, .mat-row, .mat-mdc-row, [role="row"]',
	cells: 'td, mat-cell, .mat-cell, .mat-mdc-cell, [role="cell"]',
	headers:
		'th, mat-header-cell, .mat-header-cell, .mat-mdc-header-cell, [role="columnheader"]',
	// Older AngularJS lists (cash documents) put their headers in a td row, with
	// filter rows above it: read the header cells from that row and only the rows after it.
	headerRow: "tr.tbl-header",
	// Month-scoped lists name their month in the page heading ("Lista wyciągów za Grudzień 2026").
	heading: "h1, h2, h3",
	next: 'button.mat-mdc-paginator-navigation-next, a.next, .pagination .next a, a[title="Następna strona"]',
	previous:
		'button.mat-mdc-paginator-navigation-previous, a.prev, .pagination .prev a, a[title="Poprzednia strona"]',
	range: ".mat-mdc-paginator-range-label, .pagination-info",
};

// Polish column labels, lower case, without a trailing colon. A list is
// accepted only when every `required` label is present and every data row has
// one cell per header (fail closed).
export const LIST_LABELS = {
	salesInvoices: {
		labels: {
			number: ["numer", "numer faktury", "nr faktury", "nr dokumentu"],
			issue_date: ["data wystawienia", "data"],
			sale_date: ["data sprzedaży", "data dostawy"],
			contractor: ["kontrahent", "nabywca", "odbiorca"],
			net: ["netto", "wartość netto", "kwota netto"],
			gross: ["brutto", "wartość brutto", "kwota brutto"],
			currency: ["waluta"],
			status: ["status", "status płatności", "zapłacono"],
		},
		required: ["number", "issue_date", "gross"],
	},
	statements: {
		periodPrefix: "Lista wyciągów za",
		labels: {
			number: ["numer", "numer wyciągu", "nr wyciągu"],
			// "Nazwa" holds "wyciąg za DD.MM.YYYY", "Data dodania" the upload date.
			name: ["nazwa"],
			added: ["data dodania"],
			account: [
				"rachunek",
				"konto",
				"numer rachunku",
				"rachunek bankowy",
				"numer konta bankowego",
			],
			date_from: ["data od", "od", "okres od"],
			date_to: ["data do", "do", "okres do"],
			opening: ["saldo początkowe", "saldo otwarcia"],
			closing: ["saldo końcowe", "saldo zamknięcia"],
			currency: ["waluta"],
		},
		required: ["number"],
	},
	cashDocuments: {
		periodPrefix: "Lista dokumentów kasowych za",
		labels: {
			number: ["numer", "numer dokumentu", "nr dokumentu"],
			date: ["data", "data dokumentu", "data wystawienia"],
			type: ["typ", "rodzaj"],
			contractor: ["kontrahent"],
			amount: ["kwota", "wartość"],
		},
		required: ["number", "date", "amount"],
	},
	tasks: {
		labels: {
			title: ["tytuł", "temat", "zadanie"],
			status: ["status", "stan"],
			created: ["data utworzenia", "utworzono", "data"],
			due: ["termin", "termin realizacji", "data realizacji"],
			author: ["autor", "zlecający", "utworzył"],
			assignee: ["wykonawca", "osoba odpowiedzialna", "przypisane do"],
		},
		required: ["title", "status"],
	},
	financialResults: {
		labels: {
			period: ["okres", "miesiąc", "okres rozliczeniowy"],
			revenue: ["przychody", "przychód"],
			costs: ["koszty", "koszt"],
			result: ["wynik", "wynik finansowy", "dochód"],
		},
		required: ["period", "result"],
	},
};

export const LOGIN = {
	path: /(?:^|\/)login/i,
	password: 'input[type="password"]',
};

export const CONTRACTORS = {
	table: '[qa-id="table"]',
	filterName: '[qa-id="filter-name"]',
	pageInput: '[qa-id="paginatorPage"]',
	pageSize: '[qa-id="paginatorPageSize"]',
	rows: ".mat-row",
	cells: ".mat-cell",
	headers: ".mat-header-cell",
	detailLink: 'a[qa-id="documentContractorName"]',
	headerAttribute: "qa-id",
	columns: {
		name: "tabColSort-CONTRACTOR_FULL_NAME",
		short_name: "tabColSort-CONTRACTOR_SHORT_NAME",
		nip: "tabCol-CONTRACTOR_NIP",
		address: "tabCol-CONTRACTOR_ASSIGNED_ADDRESS",
		email: "tabCol-CONTRACTOR_EMAIL",
		country: "tabCol-CONTRACTOR_COUNTRY",
	},
	country: [
		'[qa-id="countryId-input-selected"]',
		'[qa-id="countryId-input"]',
		'[qa-id="countryId"]',
	],
	pageSizeValue: 300,
	options: '[role="option"], mat-option',
};

export const DOCUMENTS = {
	supplier: String.raw`#documentEditForm\:supplier`,
	suggestionRows: String.raw`#documentEditForm\:contractorSuggBoxId tr`,
	save: String.raw`#documentEditForm\:topBtnSubmit`,
	fileName: "span.file-name",
	// Details page: the contractor input, and the file name in the page header title.
	detailContractor: '[qa-id="contractor-input"]',
	detailTitle: '[qa-id="title"]',
	progress: "input.in-progress",
	editLinks: 'a[href*="edytuj-dokument"]',
	next: "button.mat-mdc-paginator-navigation-next",
	// Companion Material paginator control for a list restored on a later page.
	previous: "button.mat-mdc-paginator-navigation-previous",
	range: ".mat-mdc-paginator-range-label",
	// Locate their Polish labels instead of guessing indexes.
	table: 'table, mat-table, [role="table"], [qa-id="table"]',
	rows: 'tr, mat-row, .mat-row, .mat-mdc-row, [role="row"]',
	cells: 'td, mat-cell, .mat-cell, .mat-mdc-cell, [role="cell"]',
	headers:
		'th, mat-header-cell, .mat-header-cell, .mat-mdc-header-cell, [role="columnheader"]',
	labels: {
		number: ["numer", "numer dokumentu", "nr dokumentu", "numer faktury"],
		date: ["data", "data dokumentu", "data wystawienia"],
		period: ["okres", "okres rozliczeniowy", "miesiąc"],
		type: ["typ", "typ dokumentu", "rodzaj dokumentu"],
		contractor: ["kontrahent", "dostawca"],
		file_name: ["nazwa pliku", "plik", "nazwa dokumentu"],
	},
};

export const AUTOMATION = {
	body: "body",
	// No captured Automation markup identifies the panel. Require an explicit
	// whitelist marker, or a list associated with a matching Polish label.
	whitelistElements:
		'[qa-id="whitelist"], [qa-id="allowed-senders"], [data-testid="whitelist"], #whitelist',
	whitelistHeadings: 'h2, h3, h4, legend, caption, [role="heading"]',
	whitelistLabels: [
		"biała lista",
		"biała lista nadawców",
		"biała lista adresów e-mail",
		"dozwoleni nadawcy",
		"lista dozwolonych adresów e-mail",
		"lista zaufanych adresów",
		"zaufani nadawcy",
	],
	whitelistLabelled: "[aria-labelledby]",
	whitelistNativeContainers: { LEGEND: "FIELDSET", CAPTION: "TABLE" },
	whitelistList:
		'table, mat-table, ul, ol, textarea, [role="table"], [role="list"]',
	addressPattern: String.raw`[\w.+-]+@dok\.saldeo\.pl`,
	mailboxPattern: String.raw`[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}`,
	pinPattern: String.raw`(?:^|\n)[ \t]*(?:kod[ \t]+)?PIN(?=[ \t]*[:–—-]|[ \t]*\r?\n)[ \t]*[:–—-]?[ \t]*(?:\r?\n[ \t]*)?\(?([\w]{4,8})(?!\w)\)?`,
	adjacentPinPattern: String.raw`^\s*\(([\w]{4,8})\)`,
};

const qa = (value) => `[qa-id="${value}"]`;

export const CONTRACTOR_FORM = {
	qa,
	control: (id) => `[formcontrolname="${id}"]`,
	input: "input, textarea",
	checkbox: 'input[type="checkbox"]',
	autocompleteTriggers: (id) => [
		`${id}-input-selected`,
		`${id}-selector`,
		`${id}-input`,
	],
	autocompleteInput: (id) => qa(`${id}-input`),
	options: '[role="option"], mat-option',
	optionFallback: "mat-option",
	add: qa("button-add-contractors"),
	username: 'input[qa-id="username"]',
	country: "countryId",
	region: {
		add: ["contractorAreaId", "contractorArea"],
		update: ["contractorArea"],
	},
	roles: { contractor: "isContractor", supplier: "isSupplier" },
	fields: {
		nip: [["nip", "nip"]],
		name: [["fullUsername", "fullUsername"]],
		short_name: [["username", "username"]],
		address: [
			["street", "street"],
			["address", "address"],
		],
		postal_code: [
			["pc", "pc"],
			["postCode", "postCode"],
		],
		city: [["city", "city"]],
		contact_person: [["contactPerson", "contactPerson"]],
		email: [["email", "email"]],
		phone: [
			["phoneNumber", "phoneNumber"],
			["telNr", "telNr"],
		],
		bank_account: [["number-0", null]],
		bank_name: [["name-0", null]],
	},
	save: qa("save-button"),
	saveButtons: 'button, [role="button"]',
	saveLabel: "Zapisz",
	edit: qa("contractorDetailsBasicDataId-editIcon"),
	submit: qa("contractorDetailsBasicDataId-submitIcon"),
};

// Document search page: one div row per document with qa-id cells numbered by row.
export const SEARCH = {
	rows: ".ds-table__row",
	fileLink: '[qa-id^="filename-link-"]',
	type: '[qa-id^="cell-type-"]',
	number: '[qa-id^="cell-number-"]',
	contractor: '[qa-id^="cell-contractor-"]',
	issued: '[qa-id^="cell-issue-date-"]',
	// "DD-MM-YYYY do MM/YYYY": the date added, then the accounting month.
	added: '[qa-id^="cell-create-date-"]',
	range: ".ds-paginator-wrapper__range-label",
	// Icon buttons of the paginator, told apart by their Material icon names.
	pageButtons: ".ds-paginator__page-buttons .ds-icon-btn",
	next: "chevron_right",
	previous: "chevron_left",
};

// ds-table list pages (sales invoices, financial summary): rows, paginator and the
// period filter. The filter's forward button carries qa-id "ds-period-filter-today-button" but
// steps one period forward (it shows chevron_right).
export const DS = {
	rows: ".ds-table__row",
	range: ".ds-paginator-wrapper__range-label",
	pageButtons: ".ds-paginator__page-buttons .ds-icon-btn",
	next: "chevron_right",
	previous: "chevron_left",
	periodLabel: '[qa-id="ds-period-filter-dropdown-btn"]',
	periodPrevious: '[qa-id="ds-period-filter-prev-button"]',
	periodNext: '[qa-id="ds-period-filter-today-button"]',
};

export const TX_DS = {
	rows: "div.mat-row",
	range: ".mat-mdc-paginator-range-label",
	pageButtons: ".mat-mdc-paginator button",
	next: null,
	previous: null,
	nextButton: ".mat-mdc-paginator-navigation-next",
	previousButton: ".mat-mdc-paginator-navigation-previous",
	periodLabel: '[qa-id="open-period-drop-down"]',
	periodPrevious: '[qa-id="minus-period"]',
	periodNext: '[qa-id="add-period"]',
	// The period buttons move only the label; "Pokaż" reloads the list.
	periodApply: '[qa-id="choose-submit-main"]',
};

export const TRANSACTIONS = {
	emptyText: "Brak wyników",
	icons:
		"mat-icon, .mat-icon, .material-icons, .material-icons-outlined, .material-symbols-outlined",
	filterButton: '[qa-id="filter-button"]',
	accountInput: '[qa-id="bankAccount-input"]',
	// The applied value as the panel shows it (a chip or a text), when present.
	accountText: '[qa-id="bankAccount-text"]',
	// Other filters (credit/debit, dates, contractor, type, settlement, amount, statement
	// name): the panel holding the account field, its controls, and active-filter markers.
	// Live (2026-12-18): .advanced-filter-content; a bare `form` would match the account field's own
	// one-field form first.
	panel:
		'.advanced-filter-content, form.saldeo-reactive-form, [role="dialog"], mat-sidenav, mat-drawer, aside, .ds-filter, .ds-filters, [qa-id*="filter-panel"], [qa-id*="filters"]',
	controls:
		'input, select, textarea, mat-select, [role="combobox"], [role="listbox"]',
	selectValue:
		".mat-mdc-select-value-text, .mat-select-value-text, .ds-select__value",
	badge: '.mat-badge-content, .ds-badge, [class*="badge"]',
	chips: '.ds-chip, mat-chip, .mat-mdc-chip, [qa-id*="filter-chip"]',
};

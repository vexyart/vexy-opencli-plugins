// this_file: vexy-generic.js
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	ArgumentError,
	AuthRequiredError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { inspectRegisteredPage, registeredTarget } from "./generic/page.js";
import {
	creditLabels,
	creditsWithSubscription,
	invoiceRows,
	providerOrigins,
	subscriptionLabels,
	subscriptionRows,
} from "./generic/readers.js";

const planColumns = [
	"plan",
	"plan_kind",
	"renewal_date",
	"trial_end_date",
	"cancellation_date",
	"plan_status",
	"billing_period",
];
const commands = [
	[
		"invoices",
		"List visible billing document links",
		[
			"number",
			"number_missing",
			"date",
			"amount",
			"currency",
			"status",
			"pdf_url",
			"target",
			"generic",
			"diagnostics",
		],
		invoiceRows,
		{ providerOrigins },
	],
	[
		"credits",
		"Read explicitly labelled page credits and plan evidence",
		[
			"balance",
			"unit",
			"currency",
			"label",
			"credit_kind",
			...planColumns,
			"confidence",
			"generic",
			"diagnostics",
		],
		({ pairs }) => creditsWithSubscription(pairs),
		{ labels: [...creditLabels, ...subscriptionLabels] },
	],
	[
		"keys-page",
		"Check sign-in and the visible create-key control",
		["login_required", "create_key_visible"],
	],
	[
		"subscriptions",
		"Read explicitly labelled subscription information",
		[
			...planColumns,
			"price",
			"currency",
			"confidence",
			"generic",
			"diagnostics",
		],
		({ pairs }) => subscriptionRows(pairs),
		{ labels: subscriptionLabels },
	],
];

for (const [name, description, columns, read, options] of commands) {
	cli({
		site: "vexy-generic",
		name,
		description,
		access: "read",
		strategy: Strategy.COOKIE,
		navigateBefore: false,
		siteSession: "ephemeral",
		defaultWindowMode: "background",
		args: [
			{ name: "target", positional: true, help: "Registered HTTPS page URL" },
			{
				name: "url",
				valueRequired: true,
				help: "Registered HTTPS page URL for programmatic calls",
			},
			...(name === "invoices"
				? [
						{
							name: "follow-tabs",
							valueRequired: true,
							help: "Set true to activate one safe invoice navigation control",
						},
					]
				: []),
			...(name !== "keys-page"
				? [
						{
							name: "observation",
							valueRequired: true,
							help: "Include the final page relation for service diagnostics",
						},
					]
				: []),
			{
				name: "origins",
				required: true,
				help: "Comma-separated registered HTTPS origins for this service",
			},
		],
		validateArgs: (args) => {
			registeredTarget(args);
		},
		columns,
		func: async (page, args) => {
			if (
				name === "invoices" &&
				args["follow-tabs"] !== undefined &&
				!["true", "false"].includes(args["follow-tabs"])
			) {
				throw new ArgumentError("Use true or false for --follow-tabs.");
			}
			const state = await inspectRegisteredPage(page, args, name, {
				...options,
				ready:
					name === "credits"
						? ({ pairs }) =>
								creditsWithSubscription(pairs)[0]?.balance !== undefined
						: name === "subscriptions"
							? ({ pairs }) => subscriptionRows(pairs).length > 0
							: name === "invoices"
								? (snapshot) => invoiceRows(snapshot).length > 0
								: undefined,
			});
			if (name === "keys-page")
				return [
					{
						login_required: state.state === "login_required",
						create_key_visible:
							state.state === "ready" && state.create === true,
					},
				];
			const observation =
				args.observation === "true"
					? { page_relation: state.page_relation }
					: {};
			if (state.state === "login_required") {
				if (args.observation === "true")
					return [{ login_required: true, ...observation }];
				throw new AuthRequiredError("the registered service");
			}
			if (state.state === "blocked")
				return [{ navigation_blocked: true, ...observation }];
			const rows = read(state);
			if (!rows.length && state.diagnostics)
				return [{ diagnostics: state.diagnostics, ...observation }];
			if (!rows.length) throw new EmptyResultError(`generic ${name}`);
			if (
				name === "credits" &&
				rows[0].balance === undefined &&
				state.diagnostics
			) {
				return [
					{
						subscription_observed: true,
						diagnostics: state.diagnostics,
						...observation,
					},
				];
			}
			return Object.keys(observation).length
				? rows.map((row) => ({ ...row, ...observation }))
				: rows;
		},
	});
}

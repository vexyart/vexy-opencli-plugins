// this_file: tests/tenant-sites.test.js
// Per-customer billing hosts: synthetic host names only.
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

const { TENANT_SITES, tenantConfig } = await import("../lib/tenant-sites.js");
for (const site of Object.keys(TENANT_SITES)) await import(`../${site}.js`);

test("a customer host under the vendor suffix builds a single-host config", () => {
	const config = tenantConfig("vexy-1password", "Example-Co.1password.com");
	expect(config.startUrl).toBe("https://example-co.1password.com/billing");
	expect(config.allowedHosts).toEqual(["example-co.1password.com"]);
});

test("hosts outside the vendor suffix, nested or empty are refused", () => {
	for (const host of [
		"example.com",
		"evil.1password.com.example.com",
		"a.b.1password.com",
		".1password.com",
		"1password.com",
		"-x.1password.com",
		"",
		undefined,
		"example.1password.com/path",
	]) {
		expect(() => tenantConfig("vexy-1password", host), String(host)).toThrow(
			"--host must be",
		);
	}
	expect(() => tenantConfig("vexy-nope", "x.1password.com")).toThrow(
		"Unknown tenant site",
	);
});

test("every tenant command is read-only, needs --host and navigates only after validation", async () => {
	for (const site of Object.keys(TENANT_SITES)) {
		for (const name of ["invoices", "invoice-pdf", "credits"]) {
			const command = definitions.get(`${site}/${name}`);
			expect(command?.access).toBe("read");
			expect(command?.navigateBefore).toBe(false);
			expect(command.args.find((arg) => arg.name === "host")?.required).toBe(
				true,
			);
		}
	}
	const visited = [];
	const page = {
		async goto(url) {
			visited.push(url);
		},
		async evaluate() {
			throw new Error("no read");
		},
	};
	await expect(
		definitions
			.get("vexy-1password/invoices")
			.func(page, { host: "evil.example.com" }),
	).rejects.toMatchObject({ code: "ARGUMENT" });
	expect(visited).toEqual([]);
});

test("a signed-out customer host raises auth-required after navigation", async () => {
	const visited = [];
	const page = {
		async goto(url) {
			visited.push(url);
		},
		async evaluate(fn) {
			if (fn.name === "readLogin")
				return {
					origin: "https://example.1password.com",
					host: "example.1password.com",
					path: "/signin",
					loggedOut: true,
				};
			throw new Error(`unexpected ${fn.name}`);
		},
	};
	await expect(
		definitions
			.get("vexy-1password/invoices")
			.func(page, { host: "example.1password.com" }),
	).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
	expect(visited).toEqual(["https://example.1password.com/billing"]);
});

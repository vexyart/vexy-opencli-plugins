// this_file: tests/download.test.js
import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import "./opencli-fixture.js";

const { fetchPdfFromNode, fetchPdfInPage } = await import("../lib/download.js");
const cache = fileURLToPath(new URL("../.cache/", import.meta.url));
const tempDirs = [];
const pdfBody = Buffer.concat([
	Buffer.from("%PDF-1.7\n"),
	Buffer.alloc(153 * 1024, 33),
]);

async function fixtureFile() {
	await mkdir(cache, { recursive: true });
	const dir = await mkdtemp(join(cache, "plugin-pdf-"));
	tempDirs.push(dir);
	const parent = join(dir, "nested");
	await mkdir(parent);
	return join(parent, "example.pdf");
}

afterEach(async () => {
	for (const dir of tempDirs.splice(0))
		await rm(dir, { recursive: true, force: true });
});

function fakePage(
	body,
	{ breakAtOffset, origin = "https://billing.example.com" } = {},
) {
	const calls = [];
	const chunks = [];
	const peer = createContext({
		AbortController,
		AbortSignal,
		URL,
		Uint8Array,
		btoa,
		location: { origin },
		fetch: async (url, init) => {
			calls.push({ url, init });
			return new Response(body);
		},
	});
	const evaluate = async (fn, ...args) => {
		if (fn.name === "readInPage" && args[1] === breakAtOffset) return "";
		const result = await runInContext(`(${fn.toString()})`, peer)(...args);
		if (fn.name === "readInPage") chunks.push(result.length);
		return result;
	};
	return {
		evaluate,
		calls,
		chunks,
		keys: () =>
			runInContext(
				"Object.keys(globalThis).filter(key => key.startsWith('__vexy_pdf_'))",
				peer,
			),
	};
}

test("round-trips an in-page PDF in bounded chunks and removes browser memory", async () => {
	const page = fakePage(pdfBody);
	const out = await fixtureFile();
	const result = await fetchPdfInPage(
		page,
		"https://billing.example.com/example.pdf",
		out,
	);
	expect(result).toEqual({
		path: out,
		bytes: pdfBody.length,
		sha256: createHash("sha256").update(pdfBody).digest("hex"),
	});
	expect(await readFile(out)).toEqual(pdfBody);
	expect(page.calls).toHaveLength(1);
	expect(page.calls[0].init).toMatchObject({
		method: "GET",
		credentials: "include",
		redirect: "error",
	});
	expect(page.chunks.length).toBeGreaterThan(1);
	expect(Math.max(...page.chunks)).toBeLessThanOrEqual(96 * 1024);
	expect(page.keys()).toEqual([]);
	await expect(
		fetchPdfInPage(page, "https://billing.example.com/example.pdf", out),
	).rejects.toThrow("already exists");
	expect(await readFile(out)).toEqual(pdfBody);
	expect(await readdir(dirname(out))).toEqual(["example.pdf"]);
	expect(page.keys()).toEqual([]);
});

test("rejects a foreign in-page request and cleans up interrupted and wrong-format data", async () => {
	const out = await fixtureFile();
	const foreign = fakePage(pdfBody);
	await expect(
		fetchPdfInPage(foreign, "https://other.example.com/example.pdf", out),
	).rejects.toThrow("same-origin");
	expect(foreign.calls).toEqual([]);
	for (const page of [
		fakePage(pdfBody, { breakAtOffset: 72 * 1024 }),
		fakePage("Not a PDF"),
	]) {
		await expect(
			fetchPdfInPage(page, "https://billing.example.com/example.pdf", out),
		).rejects.toThrow();
		expect(page.keys()).toEqual([]);
	}
	await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
});

test("follows configured redirect hosts without credentials and checks PDF content", async () => {
	const out = await fixtureFile();
	const spy = spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(
			new Response(null, {
				status: 302,
				headers: {
					location: "https://storage.example.com/example.pdf?opaque=sample",
				},
			}),
		)
		.mockResolvedValueOnce(new Response(pdfBody));
	try {
		await expect(
			fetchPdfFromNode("https://billing.example.com/example.pdf", out, [
				"billing.example.com",
				"storage.example.com",
			]),
		).resolves.toMatchObject({ path: out, bytes: pdfBody.length });
		expect(spy).toHaveBeenCalledTimes(2);
		for (const [, init] of spy.mock.calls) {
			expect(init).toMatchObject({
				method: "GET",
				credentials: "omit",
				redirect: "manual",
			});
			expect(init.headers).toBeUndefined();
		}
		expect(await readFile(out)).toEqual(pdfBody);
	} finally {
		spy.mockRestore();
	}
});

test("rejects oversized PDFs, foreign URLs, relative paths and plaintext redirects", async () => {
	const out = await fixtureFile();
	const spy = spyOn(globalThis, "fetch");
	try {
		await expect(
			fetchPdfFromNode("https://other.example.com/example.pdf", out, [
				"billing.example.com",
			]),
		).rejects.toThrow();
		await expect(
			fetchPdfFromNode(
				"https://billing.example.com/example.pdf",
				"relative.pdf",
				["billing.example.com"],
			),
		).rejects.toThrow("--out");
		expect(spy).toHaveBeenCalledTimes(0);
		spy.mockResolvedValueOnce(
			new Response(pdfBody, {
				headers: { "content-length": String(20 * 1024 * 1024 + 1) },
			}),
		);
		await expect(
			fetchPdfFromNode("https://billing.example.com/example.pdf", out, [
				"billing.example.com",
			]),
		).rejects.toThrow("size");
		spy.mockResolvedValueOnce(
			new Response(null, {
				status: 302,
				headers: { location: "http://storage.example.com/example.pdf" },
			}),
		);
		await expect(
			fetchPdfFromNode("https://billing.example.com/example.pdf", out, [
				"billing.example.com",
			]),
		).rejects.toThrow("HTTPS redirect");
		expect(spy).toHaveBeenCalledTimes(2);
		await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		spy.mockRestore();
	}
});

test("does not replace an existing file after a Node download", async () => {
	const out = await fixtureFile();
	await mkdir(dirname(out), { recursive: true });
	await writeFile(out, "existing file");
	const spy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
		new Response(pdfBody),
	);
	try {
		await expect(
			fetchPdfFromNode("https://billing.example.com/example.pdf", out, [
				"billing.example.com",
			]),
		).rejects.toThrow("already exists");
		expect(await readFile(out, "utf8")).toBe("existing file");
	} finally {
		spy.mockRestore();
	}
});

test("maps Node timeouts to a typed error without exposing the request URL", async () => {
	const out = await fixtureFile();
	const spy = spyOn(globalThis, "fetch").mockRejectedValueOnce(
		Object.assign(new Error("opaque download diagnostics"), {
			name: "TimeoutError",
		}),
	);
	try {
		await expect(
			fetchPdfFromNode("https://billing.example.com/example.pdf", out, [
				"billing.example.com",
			]),
		).rejects.toMatchObject({ code: "TIMEOUT", exitCode: 75 });
		await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		spy.mockRestore();
	}
});

test("rejects a foreign HTTPS redirect, preserving the Stripe S3 download narrowly", async () => {
	const out = await fixtureFile();
	const redirect = (location) =>
		new Response(null, { status: 302, headers: { location } });
	const spy = spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(redirect("https://foreign.example.com/example.pdf"))
		.mockResolvedValueOnce(
			redirect("https://example-bucket.s3.us-east-1.amazonaws.com/example.pdf"),
		)
		.mockResolvedValueOnce(new Response(pdfBody));
	try {
		await expect(
			fetchPdfFromNode("https://assets.withorb.com/invoice/example", out, [
				"assets.withorb.com",
			]),
		).rejects.toMatchObject({ code: "COMMAND_EXEC" });
		expect(spy).toHaveBeenCalledTimes(1);
		await expect(
			fetchPdfFromNode(
				"https://pay.stripe.com/invoice/acct_example/inv_example/pdf",
				out,
				["pay.stripe.com"],
			),
		).resolves.toMatchObject({ path: out, bytes: pdfBody.length });
		expect(spy.mock.calls[2][1].credentials).toBe("omit");
	} finally {
		spy.mockRestore();
	}
});

test("follows Orb's asset redirect only to its own bucket", async () => {
	const out = await fixtureFile();
	const redirect = (location) =>
		new Response(null, { status: 302, headers: { location } });
	const spy = spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(
			redirect("https://orb-prod-assets.s3.amazonaws.com/example"),
		)
		.mockResolvedValueOnce(new Response(pdfBody))
		.mockResolvedValueOnce(
			redirect("https://other-bucket.s3.amazonaws.com/example"),
		);
	try {
		await expect(
			fetchPdfFromNode("https://assets.withorb.com/invoice/example", out, [
				"assets.withorb.com",
			]),
		).resolves.toMatchObject({ path: out, bytes: pdfBody.length });
		expect(spy.mock.calls[1][1].credentials).toBe("omit");
		await expect(
			fetchPdfFromNode("https://assets.withorb.com/invoice/example", out, [
				"assets.withorb.com",
			]),
		).rejects.toMatchObject({ code: "COMMAND_EXEC" });
	} finally {
		spy.mockRestore();
	}
});

test("rejects a missing output parent before any network or browser call", async () => {
	const file = await fixtureFile();
	const out = join(dirname(file), "does-not-exist", "example.pdf");
	const spy = spyOn(globalThis, "fetch");
	const page = fakePage(pdfBody);
	try {
		await expect(
			fetchPdfFromNode("https://billing.example.com/example.pdf", out, [
				"billing.example.com",
			]),
		).rejects.toThrow("already exist");
		await expect(
			fetchPdfInPage(page, "https://billing.example.com/example.pdf", out),
		).rejects.toThrow("already exist");
		expect(spy).not.toHaveBeenCalled();
		expect(page.calls).toEqual([]);
		expect(await readdir(dirname(file))).toEqual([]);
	} finally {
		spy.mockRestore();
	}
});

test("a late browser fetch cannot republish its buffer after timeout cleanup", async () => {
	const out = await fixtureFile();
	let resolveFetch;
	const peer = createContext({
		AbortController,
		AbortSignal,
		URL,
		Uint8Array,
		location: { origin: "https://billing.example.com" },
		fetch: () =>
			new Promise((resolve) => {
				resolveFetch = resolve;
			}),
	});
	let latePreparation;
	const page = {
		evaluate: async (fn, ...args) => {
			const evaluation = runInContext(`(${fn.toString()})`, peer)(...args);
			if (fn.name === "prepareInPage") {
				latePreparation = evaluation;
				throw Object.assign(new Error("synthetic evaluation timeout"), {
					code: "TIMEOUT",
				});
			}
			return evaluation;
		},
	};
	await expect(
		fetchPdfInPage(page, "https://billing.example.com/example.pdf", out),
	).rejects.toMatchObject({ code: "TIMEOUT", exitCode: 75 });
	resolveFetch(new Response(pdfBody));
	await expect(latePreparation).resolves.toEqual({ error: "closed" });
	expect(
		runInContext(
			"Object.keys(globalThis).filter(key => key.startsWith('__vexy_pdf_'))",
			peer,
		),
	).toEqual([]);
	await expect(readFile(out)).rejects.toMatchObject({ code: "ENOENT" });
});

test("generic per-call direct PDF uses its already validated URL without collecting billing rows again", async () => {
	await import("../vexy-groq.js");
	const { definitions } = await import("./opencli-fixture.js");
	const handler = definitions.get("vexy-groq/invoice-pdf").func;
	const previous = process.env.VEXY_INVOICE_URL;
	process.env.VEXY_INVOICE_URL =
		"https://console.groq.com/settings/billing/invoice-example.pdf";
	const page = fakePage(pdfBody, { origin: "https://console.groq.com" });
	const called = [];
	const bound = {
		evaluate: (fn, ...args) => {
			called.push(fn.name);
			if (fn.name === "readLogin") {
				return {
					origin: "https://console.groq.com",
					host: "console.groq.com",
					path: "/settings/billing",
				};
			}
			if (fn.name === "readBillingLinks")
				throw new Error("Already validated invoice should not rescan rows");
			return page.evaluate(fn, ...args);
		},
	};
	try {
		const out = await fixtureFile();
		expect(await handler(bound, { out })).toEqual([
			{
				path: out,
				bytes: pdfBody.length,
				sha256: createHash("sha256").update(pdfBody).digest("hex"),
			},
		]);
		expect(called).not.toContain("readBillingLinks");
	} finally {
		if (previous === undefined) delete process.env.VEXY_INVOICE_URL;
		else process.env.VEXY_INVOICE_URL = previous;
	}
});

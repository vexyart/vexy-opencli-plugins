// this_file: tests/flow.test.js
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definitions } from "./opencli-fixture.js";

await import("../vexy-flow.js");
const { bestModel, imageInfo, pickModel } = await import("../lib/flow.js");
const command = (name) => definitions.get(`vexy-flow/${name}`);

const PROJECT = "11111111-1111-4111-8111-111111111111";
const FIRST = "aaaaaaaa-1111-4111-8111-111111111111";
const SECOND = "bbbbbbbb-1111-4111-8111-111111111111";
const MADE = "cccccccc-1111-4111-8111-111111111111";
const LITE = "Nano Banana 2 Lite";

function jpeg(width, height, tail = 0) {
	const head = Buffer.from([
		0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3,
	]);
	head.writeUInt16BE(height, 13);
	head.writeUInt16BE(width, 15);
	return Buffer.concat([head, Buffer.alloc(tail, 7)]);
}

const generated = (id, name, prompt = "") => ({
	id,
	name,
	prompt,
	facts: ["Created Dec 22, 2026", "🍌 Nano Banana 3", "•", "2K", "16:9"],
});

// A stand-in for the Flow page, answering each in-page function by its name.
function flowPage(options = {}) {
	const state = {
		tiles: [generated(FIRST, "One"), generated(SECOND, "Two")],
		sizes: ["2K Original size (2K)", "4K Upscaled", "8K Upscaled"],
		files: { "": jpeg(5440, 3060, 2_000_000) },
		cost: "will use 0 credit",
		status: "ready",
		clicks: [],
		sent: 0,
		at: 0,
		chips: 0,
		text: "",
		chosen: { "2k": true, High: true, x1: true },
		model: "Nano Banana 3",
		ratio: "16:9",
		...options,
	};
	let menu = [];
	let file;
	let open = "";
	const answers = {
		pageStatus: () => state.status,
		// Like Flow, keep only the tiles near the scroll position in the page.
		readTiles: () =>
			state.tiles.slice(state.at, state.at + (state.window ?? Infinity)),
		scrollToTop: () => {
			state.at = 0;
			return true;
		},
		readProjects: () => [{ id: PROJECT, title: "P", url: "u" }],
		scrollGrid: () => {
			if (state.at + (state.window ?? Infinity) >= state.tiles.length)
				return false;
			state.at++;
			return true;
		},
		exists: () => true,
		isGone: () => {
			// The previous menu lingers for one look, as it does while fading.
			const gone = !state.fading;
			state.fading = false;
			return gone;
		},
		openTileMenu: (id) => {
			open = id;
			return true;
		},
		downloadSizes: () => state.sizes,
		captureStatus: () => {
			if (state.captureError) return { error: state.captureError };
			file = state.files[open] ?? state.files[""];
			return { size: file.length };
		},
		readCapture: (from, to) => file.subarray(from, to).toString("base64"),
		overlayMatch: () => state.cost,
		labels: (selector) => {
			if (selector.includes("menuitem"))
				return [...menu, ...(state.fading ? ["🍌 Stale"] : [])].map((text) => ({
					text,
				}));
			if (selector.includes("radio"))
				return ["1k", "2k", "Low", "Medium", "High", "x1", "x2"].map(
					(text) => ({ text, checked: Boolean(state.chosen[text]) }),
				);
			return [
				{ text: `🍌 ${state.model}`, aria: "" },
				{ text: state.ratio, aria: `Aspect ratio: ${state.ratio}` },
			];
		},
		clickLabel: (_selector, source) => {
			state.clicks.push(source);
			if (source.startsWith("^Select model"))
				menu = [`🍌 ${LITE}`, "🍌 Nano Banana 2.1", "🍌 Nano Banana 3"];
			else if (source.startsWith("^Aspect"))
				menu = ["16:9Widescreen", "4:5Social"];
			else if (menu.length) {
				const hit = menu.find((text) => new RegExp(source).test(text));
				if (!hit) throw new Error(`no menu item matches ${source}`);
				if (/Banana/.test(hit)) state.model = hit.slice(3);
				else if (!state.stuck) state.ratio = hit.match(/\d+:\d+/)[0];
				menu = [];
				state.fading = true;
			} else if (/^\^\w+\$$/.test(source)) {
				const value = source.slice(1, -1);
				if (/^x\d$/.test(value)) state.chosen.x1 = state.chosen.x2 = false;
				state.chosen[value] = true;
			}
			if (source === "^Add to prompt$") state.chips++;
			return true;
		},
		hasFileInput: () => true,
		addFilePart: (part) => {
			if (part.length > 1_000_000) throw new Error("message too large");
			state.uploaded = Buffer.concat([
				state.uploaded ?? Buffer.alloc(0),
				Buffer.from(part, "base64"),
			]);
		},
		uploadedTile: (known, name) => ({ id: MADE, name, known }),
		hasChips: (count) => state.chips === count,
		writePrompt: (text) => {
			state.text = state.mangle ? text.slice(1) : text;
		},
		composerState: () => ({
			text: state.text,
			direct: true,
			chips: state.chips,
			busy: 0,
			canSend: true,
		}),
		focusSend: () => true,
		readFailures: () => (state.sent && state.failure ? [state.failure] : []),
	};
	return {
		state,
		async goto(url) {
			state.url = url;
		},
		async sleep() {},
		async evaluate(fn, ...args) {
			return answers[fn.name]?.(...args);
		},
		async nativeKeyPress(key) {
			expect(key).toBe("Enter");
			if (state.hidden)
				throw new Error("Native input requires a visible browser page");
			state.sent++;
			if (state.keyError) throw new Error(state.keyError);
			if (!state.failure)
				state.tiles = [generated(MADE, "Made", state.text), ...state.tiles];
		},
	};
}

let folder;
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "vexy-flow-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const download = (page, args) =>
	command("download").func(page, {
		size: "4k",
		out: folder,
		project: PROJECT,
		...args,
	});
const image = (page, args) =>
	command("image").func(page, {
		prompt: "A fox",
		ratio: "16:9",
		count: 1,
		size: "4k",
		out: folder,
		project: PROJECT,
		wait: 1,
		...args,
	});

test("the newest full Nano Banana is the default and names are matched exactly", () => {
	const names = [LITE, "Nano Banana 2.1", "Nano Banana 3"];
	expect(bestModel(names)).toBe("Nano Banana 3");
	expect(bestModel([...names, "Nano Banana 3.1", "Nano Banana 4 Lite"])).toBe(
		"Nano Banana 3.1",
	);
	expect(pickModel(names, "2.1")).toBe("Nano Banana 2.1");
	expect(pickModel(names, "nano-banana-2-lite")).toBe(LITE);
	expect(() => pickModel(names, "banana")).toThrow("It offers");
});

test("image dimensions come from JPEG and PNG headers; other data is refused", () => {
	expect(imageInfo(jpeg(10880, 6120))).toEqual({
		ext: ".jpg",
		width: 10880,
		height: 6120,
	});
	const png = Buffer.alloc(33);
	png.writeUInt32BE(0x89504e47, 0);
	png.writeUInt32BE(640, 16);
	png.writeUInt32BE(480, 20);
	expect(imageInfo(png)).toEqual({ ext: ".png", width: 640, height: 480 });
	for (const bad of ["", "<html>", "\xff\xd8"])
		expect(() => imageInfo(Buffer.from(bad, "latin1"))).toThrow("not a");
});

test("several images in one run each keep their own bytes", async () => {
	const files = {
		[FIRST]: jpeg(5440, 3060, 2_000_000),
		[SECOND]: jpeg(3060, 5440, 5),
	};
	const rows = await download(flowPage({ files }), {
		ids: `${FIRST}, ${SECOND}`,
	});
	expect(rows.map((r) => r.width)).toEqual([5440, 3060]);
	expect(rows[0].path).toBe(join(folder, "One_aaaaaaaa_4k.jpg"));
	expect(await readFile(rows[0].path)).toEqual(files[FIRST]);
	expect(await readFile(rows[1].path)).toEqual(files[SECOND]);
	expect(await readdir(folder)).toHaveLength(2);
});

test("a file smaller than the requested size is refused, not saved", async () => {
	const page = flowPage(); // Serves a 4K file.
	await expect(download(page, { ids: FIRST, size: "8k" })).rejects.toThrow(
		"returned 5440x3060 for 8K",
	);
	expect(await readdir(folder)).toEqual([]);
});

test("a size Flow does not offer is an error that lists the real choices", async () => {
	await expect(
		download(flowPage({ sizes: ["Original"] }), { ids: FIRST, size: "8k" }),
	).rejects.toThrow("It offers: Original.");
	await expect(
		download(flowPage({ captureError: "Upscaling failed" }), { ids: FIRST }),
	).rejects.toThrow("Upscaling failed");
});

test("existing files are never replaced and --out gets the true extension", async () => {
	const taken = join(folder, "one.jpg");
	await writeFile(taken, "mine");
	await expect(
		download(flowPage(), { ids: FIRST, out: taken }),
	).rejects.toMatchObject({ code: "ARGUMENT" });
	await expect(
		download(flowPage(), { ids: FIRST, out: join(folder, "one.png") }),
	).rejects.toThrow("already exists");
	expect(await readFile(taken, "utf8")).toBe("mine");
	const [row] = await download(flowPage(), {
		ids: FIRST,
		out: join(folder, "two.png"),
	});
	expect(row.path).toBe(join(folder, "two.jpg"));
	expect((await readdir(folder)).sort()).toEqual(["one.jpg", "two.jpg"]);
});

test("bad IDs, unknown images, sign-in and missing projects are reported", async () => {
	for (const ids of ["", "nope", `${FIRST}x`])
		await expect(download(flowPage(), { ids })).rejects.toMatchObject({
			code: "ARGUMENT",
		});
	await expect(download(flowPage(), { ids: MADE })).rejects.toThrow(
		"not in this Flow project",
	);
	await expect(
		command("images").func(flowPage({ status: "login" }), { limit: 5 }),
	).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
	await expect(
		command("images").func(flowPage({ status: "missing" }), {
			project: PROJECT,
			limit: 5,
		}),
	).rejects.toMatchObject({ code: "ARGUMENT" });
});

test("images are described from the facts Flow shows", async () => {
	const upload = {
		id: SECOND,
		name: "in.jpg",
		prompt: "",
		facts: ["Created Dec 22, 2026", "Uploaded image", "1904x640"],
	};
	const rows = await command("images").func(
		flowPage({ tiles: [generated(FIRST, "One", "A fox"), upload] }),
		{ project: PROJECT, limit: 5 },
	);
	expect(rows[0]).toEqual({
		id: FIRST,
		name: "One",
		kind: "generated",
		model: "Nano Banana 3",
		size: "2K",
		ratio: "16:9",
		created: "Dec 22, 2026",
		prompt: "A fox",
	});
	expect(rows[1]).toMatchObject({ kind: "upload", size: "1904x640" });
});

test("one prompt with a reference is sent once and its image saved", async () => {
	const page = flowPage();
	const [row] = await image(page, { image: FIRST, ratio: "4:5" });
	expect(page.state.sent).toBe(1);
	expect(page.state.chips).toBe(1);
	expect(row).toMatchObject({
		status: "saved",
		id: MADE,
		model: "Nano Banana 3",
		ratio: "4:5",
		resolution: "2k",
		thinking: "High",
		credits: 0,
		width: 5440,
	});
});

test("models lists each model's own choices, without a closing menu's items", async () => {
	const rows = await command("models").func(flowPage(), { project: PROJECT });
	expect(rows.map((r) => [r.model, r.default])).toEqual([
		[LITE, false],
		["Nano Banana 2.1", false],
		["Nano Banana 3", true],
	]);
	for (const row of rows) expect(row.ratios).toEqual(["16:9", "4:5"]);
});

test("upload sends the file's bytes and returns its new ID", async () => {
	const file = join(folder, "in, one.png");
	const pixels = Buffer.alloc(3_000_001, "pixels"); // Takes several messages.
	await writeFile(file, pixels);
	const page = flowPage();
	const upload = command("upload");
	expect(await upload.func(page, { files: file, project: PROJECT })).toEqual([
		{ id: MADE, name: "in, one.png", project: PROJECT },
	]);
	expect(page.state.uploaded.equals(pixels)).toBe(true);
	for (const files of ["", FIRST, join(folder, "none.png")])
		await expect(upload.func(page, { files })).rejects.toMatchObject({
			code: "ARGUMENT",
		});
});

test("a dry run changes settings only", async () => {
	const page = flowPage();
	const [row] = await image(page, { "dry-run": true, image: FIRST });
	expect(row.status).toBe("dry-run");
	expect([page.state.sent, page.state.chips]).toEqual([0, 0]);
});

test("a prompt that costs credits needs --yes", async () => {
	const cost = "will use 1,200 credit";
	const page = flowPage({ cost });
	await expect(image(page)).rejects.toThrow("1200 Flow credits");
	expect(page.state.sent).toBe(0);
	const [row] = await image(flowPage({ cost }), { yes: true });
	expect(row).toMatchObject({ status: "saved", credits: 1200 });
});

test("nothing is sent when Flow did not take the prompt, ratio or settings", async () => {
	for (const [options, args] of [
		[{ mangle: true }, {}],
		[{ stuck: true }, { ratio: "4:5" }],
		[{}, { ratio: "7:3" }],
		[{}, { resolution: "9k" }],
		[{}, { model: "Imagen" }],
		[{}, { prompt: "  " }],
		[{}, { image: join(folder, "missing.jpg") }],
		[{ hidden: true }, {}],
	]) {
		const page = flowPage(options);
		await expect(image(page, args)).rejects.toThrow();
		expect(page.state.sent).toBe(0);
	}
});

test("images outside the loaded part of the grid are found in any order", async () => {
	const rows = await download(flowPage({ window: 1 }), {
		ids: `${SECOND},${FIRST}`,
	});
	expect(rows.map((r) => r.id)).toEqual([SECOND, FIRST]);
});

test("a new image is seen after an older reference scrolled the grid", async () => {
	const page = flowPage({ window: 1 });
	const [row] = await image(page, { image: SECOND });
	expect(row).toMatchObject({ status: "saved", id: MADE });
});

test("a send with an unknown outcome never claims that nothing was sent", async () => {
	const page = flowPage({ keyError: "socket closed", failure: "x" });
	const error = await image(page).catch((e) => e);
	expect(error.message).toContain("may have been sent");
	expect(error.message).toContain("before trying again");
	expect(error.code).toBe("COMMAND_EXEC"); // OpenCLI tells users to retry a TIMEOUT.
	await expect(image(flowPage({ hidden: true }))).rejects.toThrow(
		"Nothing was sent",
	);
});

test("a refused prompt reports Flow's reason and is not sent again", async () => {
	const page = flowPage({ failure: "Failed This prompt might violate policy" });
	await expect(image(page)).rejects.toThrow("might violate policy");
	expect(page.state.sent).toBe(1);
});

test("a finished image is still reported when saving it fails", async () => {
	const page = flowPage({ captureError: "Upscaling failed" });
	const [row] = await image(page);
	expect(row).toMatchObject({ status: "generated", id: MADE });
	expect(row.error).toContain(`download ${MADE} --project ${PROJECT}`);
	expect(page.state.sent).toBe(1);
});

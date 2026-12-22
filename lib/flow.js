// this_file: lib/flow.js
// Google Flow (flow.google.com) through its own page. Flow has no public API, and
// its internal calls change, so every step uses the controls a person would.
import { createHash, randomUUID } from "node:crypto";
import { link, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
	TimeoutError,
} from "@jackwener/opencli/errors";
import * as inPage from "./flow-page.js";

export const FLOW_HOST = "flow.google.com";
const HOME = `https://${FLOW_HOST}/`;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const OVERLAY = ".cdk-overlay-container ";
const MENU_ITEM = `${OVERLAY}[role^=menuitem]`;
const RADIO = `${OVERLAY}button[role=radio]`;
const TILE = "flow-image-tile";
const EDITOR = "flow-base-prompt-box [contenteditable=true]";
const CHUNK = 1_500_000; // Bytes per read; base64 adds a third.
const UPLOAD_CHUNK = 480_000; // OpenCLI refuses messages of 1 MiB or more.
const UI_WAIT = 20;
const UPSCALE_WAIT = 300;
export const SIZES = ["original", "1k", "2k", "4k", "8k"];
// Least pixels, in millions, for a file to count as that size. Flow's 2K, 4K
// and 8K files hold about 4, 16 and 64 million whatever the aspect ratio.
const MIN_MEGAPIXELS = {
	original: 0,
	"1k": 0.6,
	"2k": 2.5,
	"4k": 10,
	"8k": 40,
};
const MIME = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".heic": "image/heic",
	".heif": "image/heif",
};

async function until(page, seconds, what, fn, ...args) {
	const deadline = Date.now() + seconds * 1000;
	do {
		const value = await page.evaluate(fn, ...args);
		if (value) return value;
		await page.sleep(0.5);
	} while (Date.now() < deadline);
	throw new TimeoutError(`Google Flow: ${what}`, seconds);
}

const click = (page, selector, source, what) =>
	until(page, UI_WAIT, what, inPage.clickLabel, selector, source);

async function open(page, url, selector) {
	await page.goto(url);
	const status = await until(
		page,
		45,
		"loading the page",
		inPage.pageStatus,
		selector,
	);
	if (status === "login") throw new AuthRequiredError(FLOW_HOST);
	if (status === "missing")
		throw new ArgumentError(
			"Flow has no such project for the account signed in to this profile.",
		);
}

// Read a whole grid by id, from the top. Flow keeps only the tiles near the
// visible part in the page, so one look never shows them all.
async function collect(page, read, selector, done) {
	const found = new Map();
	await toTop(page, selector);
	for (let still = 0; still < 3; ) {
		const before = found.size;
		for (const item of await page.evaluate(read))
			if (!found.has(item.id)) found.set(item.id, item);
		if (done(found)) break;
		const moved = await page.evaluate(inPage.scrollGrid, selector);
		still = moved || found.size > before ? 0 : still + 1;
		await page.sleep(0.6);
	}
	return [...found.values()];
}

async function toTop(page, selector) {
	if (await page.evaluate(inPage.scrollToTop, selector)) await page.sleep(1);
}

export async function listProjects(page, { limit = 20 } = {}) {
	if (!Number.isInteger(limit) || limit < 1)
		throw new ArgumentError("--limit must be a positive whole number.");
	await open(page, HOME, "[role=tab]");
	await click(page, "[role=tab]", "Projects$", "opening Projects");
	await page.sleep(1.5);
	const rows = await collect(
		page,
		inPage.readProjects,
		"flow-project-card",
		(found) => found.size >= limit,
	);
	return rows.slice(0, limit);
}

export async function openProject(page, value) {
	const given = String(value ?? "").trim();
	let id = given.match(UUID)?.[0].toLowerCase();
	if (given && !id)
		throw new ArgumentError("--project must be a Flow project ID or URL.");
	if (!id) {
		// Flow lists the most recently used project first.
		[{ id } = {}] = await listProjects(page, { limit: 1 });
		if (!id)
			throw new CommandExecutionError(
				"This account has no Flow project. Create one at flow.google.com.",
			);
	}
	await open(page, `${HOME}project/${id}`, EDITOR);
	return id;
}

function imageRow(tile) {
	const { id, name, prompt, facts } = tile;
	const fact = (re) => facts.find((text) => re.test(text)) ?? "";
	const uploaded = facts.includes("Uploaded image");
	return {
		id,
		name,
		kind: uploaded ? "upload" : facts.length ? "generated" : "",
		model: fact(/banana|imagen/i).replace(/^[^\p{L}]+/u, ""),
		size: fact(/^(\dK|\d+x\d+)$/i),
		ratio: fact(/^\d+:\d+$/),
		created: fact(/^Created /).replace("Created ", ""),
		prompt,
	};
}

export async function listImages(page, { project, limit = 50 } = {}) {
	if (!Number.isInteger(limit) || limit < 1)
		throw new ArgumentError("--limit must be a positive whole number.");
	await openProject(page, project);
	await page.sleep(2.5); // An empty project never shows a tile to wait for.
	const tiles = await collect(
		page,
		inPage.readTiles,
		TILE,
		(found) => found.size >= limit,
	);
	return tiles.slice(0, limit).map(imageRow);
}

export async function readCredits(page) {
	await openProject(page);
	await click(page, "button", "^Settings$", "opening Settings");
	const text = await until(
		page,
		UI_WAIT,
		"reading credits",
		inPage.overlayMatch,
		"[\\d,.]+\\s+Google Flow credits[\\s\\S]{0,80}",
	);
	return {
		credits: Number(text.split("Google")[0].replace(/\D/g, "")),
		resets: text.match(/Resets ([^\n]+)/)?.[1] ?? "",
	};
}

// --- Saving files ---------------------------------------------------------

export function imageInfo(buffer) {
	if (buffer.length > 24 && buffer.readUInt32BE(0) === 0x89504e47)
		return {
			ext: ".png",
			width: buffer.readUInt32BE(16),
			height: buffer.readUInt32BE(20),
		};
	if (buffer.length > 4 && buffer.readUInt16BE(0) === 0xffd8) {
		for (let at = 2; at + 9 < buffer.length; ) {
			const marker = buffer[at + 1];
			// Start-of-frame segments hold the dimensions; C4, C8 and CC are not SOF.
			if (
				marker >= 0xc0 &&
				marker <= 0xcf &&
				![0xc4, 0xc8, 0xcc].includes(marker)
			)
				return {
					ext: ".jpg",
					width: buffer.readUInt16BE(at + 7),
					height: buffer.readUInt16BE(at + 5),
				};
			at += 2 + buffer.readUInt16BE(at + 2);
		}
	}
	throw new CommandExecutionError(
		"Flow returned a file that is not a complete JPEG or PNG image.",
	);
}

const isFolder = async (path) =>
	(await stat(path).catch(() => null))?.isDirectory() ?? false;

// Decide where files go before spending time on them.
async function planOutput(out, count) {
	const path = resolve(String(out || "."));
	if (await isFolder(path)) return { folder: path };
	if (count > 1)
		throw new ArgumentError(
			"--out must be an existing folder when saving several images.",
		);
	if (!(await isFolder(dirname(path))))
		throw new ArgumentError("The --out folder must already exist.");
	if (await stat(path).catch(() => null))
		throw new ArgumentError("The --out file already exists.");
	return { file: path };
}

async function saveImage(buffer, { folder, file }, { id, name, size }) {
	const { ext, width, height } = imageInfo(buffer);
	const megapixels = (width * height) / 1e6;
	if (megapixels < MIN_MEGAPIXELS[size])
		throw new CommandExecutionError(
			`Flow returned ${width}x${height} for ${size.toUpperCase()}; nothing was saved.`,
		);
	const slug =
		name
			.normalize("NFKD")
			.replace(/\.\w{3,4}$/, "")
			.replace(/[^\p{L}\p{N}]+/gu, "-")
			.replace(/^-|-$/g, "")
			.slice(0, 60) || "flow";
	// Keep the true format's extension, whatever --out asked for.
	const path = folder
		? join(folder, `${slug}_${id.slice(0, 8)}_${size}${ext}`)
		: extname(file).replace("jpeg", "jpg").toLowerCase() === ext
			? file
			: `${file.slice(0, file.length - extname(file).length)}${ext}`;
	const staging = join(dirname(path), `.vexy-flow-${randomUUID()}`);
	try {
		await writeFile(staging, buffer, { flag: "wx" });
		await link(staging, path); // Unlike rename, this never overwrites.
	} catch (error) {
		throw new CommandExecutionError(
			error?.code === "EEXIST"
				? `The output file already exists: ${path}`
				: `Could not write ${path}: ${error?.code}`,
		);
	} finally {
		await rm(staging, { force: true });
	}
	return {
		id,
		size,
		width,
		height,
		bytes: buffer.length,
		path,
		sha256: createHash("sha256").update(buffer).digest("hex"),
	};
}

async function findTile(page, id) {
	const tiles = await collect(page, inPage.readTiles, TILE, (f) => f.has(id));
	const tile = tiles.find((t) => t.id === id);
	if (!tile)
		throw new ArgumentError(`Image ${id} is not in this Flow project.`);
	return tile;
}

async function tileAction(page, id, action) {
	await page.evaluate(inPage.closeOverlays);
	await until(page, UI_WAIT, "opening the image menu", inPage.openTileMenu, id);
	await click(page, MENU_ITEM, `^${action}$`, `choosing ${action}`);
}

// Fetch one image at one size through Flow's Download menu.
async function readCaptured(page, size) {
	const status = await until(
		page,
		UPSCALE_WAIT,
		`waiting for the ${size} file`,
		inPage.captureStatus,
	);
	if (status.error)
		throw new CommandExecutionError(
			`Flow could not deliver the ${size} file: ${status.error}`,
		);
	const parts = [];
	for (let at = 0; at < status.size; at += CHUNK)
		parts.push(
			Buffer.from(
				await page.evaluate(inPage.readCapture, at, at + CHUNK),
				"base64",
			),
		);
	const buffer = Buffer.concat(parts);
	if (buffer.length !== status.size)
		throw new CommandExecutionError("The image transfer was incomplete.");
	return buffer;
}

// Fetch one image at one size through Flow's Download menu.
async function fetchImage(page, id, size) {
	// Uploads have no size list: Download saves them at once, so listen first.
	await page.evaluate(inPage.captureDownloads, id);
	try {
		await tileAction(page, id, "Download");
		const offered = await until(
			page,
			UI_WAIT,
			"reading the download sizes",
			inPage.downloadSizes,
			MENU_ITEM,
		);
		const wanted = size === "original" ? "Original" : `^${size}`;
		if (!offered.some((text) => new RegExp(wanted, "i").test(text)))
			throw new ArgumentError(
				`Flow does not offer ${size} for ${id}. It offers: ${offered.join(", ")}.`,
			);
		if (offered[0] !== "Original")
			await click(page, MENU_ITEM, wanted, `choosing ${size}`);
		return await readCaptured(page, size);
	} finally {
		await page.evaluate(inPage.stopCapture).catch(() => {});
		await page.evaluate(inPage.closeOverlays).catch(() => {});
	}
}

const split = (value) =>
	String(value ?? "")
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);

export async function downloadImages(page, args) {
	const ids = split(args.ids);
	if (!ids.length || ids.some((id) => id.match(UUID)?.[0] !== id))
		throw new ArgumentError("Give one or more full image IDs from `images`.");
	const plan = await planOutput(args.out, ids.length);
	await openProject(page, args.project);
	const rows = [];
	for (const id of ids) {
		const { name } = await findTile(page, id);
		const buffer = await fetchImage(page, id, args.size);
		rows.push(await saveImage(buffer, plan, { id, name, size: args.size }));
	}
	return rows;
}

// --- Making images --------------------------------------------------------

async function openImageSettings(page) {
	await page.evaluate(inPage.openDirectMenu);
	await click(
		page,
		`${OVERLAY}[role=option]`,
		"^/?image|/image",
		"switching to direct image mode",
	);
	await click(
		page,
		"flow-base-prompt-box button",
		"^Settings trigger$",
		"opening the image settings",
	);
	await until(
		page,
		UI_WAIT,
		"reading the image settings",
		inPage.exists,
		RADIO,
	);
}

const menuTexts = async (page, trigger, what) => {
	// A closing menu fades out; its items would mix with the next menu's.
	await until(page, UI_WAIT, what, inPage.isGone, MENU_ITEM);
	await click(page, `${OVERLAY}button`, trigger, what);
	await until(page, UI_WAIT, what, inPage.exists, MENU_ITEM);
	return (await page.evaluate(inPage.labels, MENU_ITEM)).map((l) => l.text);
};

const plain = (text) => text.replace(/^[^\p{L}\p{N}]+/u, "");
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MODEL_TRIGGER = "^Select model family$";
const RATIO_TRIGGER = "^Aspect ratio";

// The newest full Nano Banana: 3 beats 2.1, and Lite never wins.
export function bestModel(names) {
	const version = (name) => Number(name.match(/banana (\d+(?:\.\d+)?)/i)?.[1]);
	return names
		.filter((name) => !/lite/i.test(name) && version(name))
		.sort((a, b) => version(b) - version(a))[0];
}

export function pickModel(names, wanted) {
	if (!wanted) return bestModel(names) ?? names[0];
	const key = (text) => text.toLowerCase().replace(/[^a-z0-9.]/g, "");
	const hit =
		names.find((name) => key(name) === key(wanted)) ??
		names.find((name) => key(name) === key(`nano banana ${wanted}`));
	if (!hit)
		throw new ArgumentError(
			`Flow has no image model "${wanted}". It offers: ${names.join(", ")}.`,
		);
	return hit;
}

async function setRadio(page, wanted, group) {
	const values = (await page.evaluate(inPage.labels, RADIO))
		.map((l) => l.text)
		.filter((text) => group.test(text));
	const value = wanted
		? values.find((text) => text.toLowerCase() === wanted.toLowerCase())
		: values.at(-1);
	if (!value) {
		if (!wanted) return ""; // This model has no such setting.
		throw new ArgumentError(
			`This model does not offer "${wanted}". It offers: ${values.join(", ") || "nothing here"}.`,
		);
	}
	await click(page, RADIO, `^${escapeRegExp(value)}$`, `choosing ${value}`);
	const chosen = await page.evaluate(inPage.labels, RADIO);
	if (!chosen.some((l) => l.text === value && l.checked))
		throw new CommandExecutionError(`Flow did not accept "${value}".`);
	return value;
}

async function applySettings(page, args) {
	const models = (
		await menuTexts(page, MODEL_TRIGGER, "opening the model list")
	).map(plain);
	const model = pickModel(models, args.model);
	await click(page, MENU_ITEM, `${escapeRegExp(model)}$`, `choosing ${model}`);
	await page.sleep(0.6);
	const ratios = (
		await menuTexts(page, RATIO_TRIGGER, "opening the ratio list")
	).map((text) => text.match(/\d+:\d+/)?.[0]);
	if (!ratios.includes(args.ratio))
		throw new ArgumentError(
			`${model} does not offer ${args.ratio}. It offers: ${ratios.join(", ")}.`,
		);
	// Labels join as "16:9Widescreen", so only a digit may not follow.
	await click(
		page,
		MENU_ITEM,
		`(^|\\D)${args.ratio}(?!\\d)`,
		`choosing ${args.ratio}`,
	);
	await page.sleep(0.6);
	const chosen = {
		model,
		ratio: args.ratio,
		resolution: await setRadio(page, args.resolution, /^\d+k$/i),
		thinking: await setRadio(page, args.thinking, /^(low|medium|high)$/i),
		count: Number((await setRadio(page, `x${args.count}`, /^x\d$/)).slice(1)),
	};
	const shown = (await page.evaluate(inPage.labels, `${OVERLAY}button`)).map(
		(l) => `${plain(l.text)}\n${l.aria}`,
	);
	if (
		!shown.some((text) => text.startsWith(`${model}\n`)) ||
		!shown.some((text) => text.endsWith(`Aspect ratio: ${args.ratio}`))
	)
		throw new CommandExecutionError(
			"Flow did not keep the chosen model and aspect ratio; nothing was sent.",
		);
	const cost = await until(
		page,
		UI_WAIT,
		"reading the credit cost",
		inPage.overlayMatch,
		"will use\\s+[\\d,.]+\\s+credit",
	);
	chosen.credits = Number(cost.replace(/\D/g, ""));
	await page.evaluate(inPage.closeOverlays);
	return chosen;
}

export async function listModels(page, { project } = {}) {
	await openProject(page, project);
	await openImageSettings(page);
	const names = (
		await menuTexts(page, MODEL_TRIGGER, "opening the model list")
	).map(plain);
	const best = bestModel(names);
	const rows = [];
	for (const [index, model] of names.entries()) {
		if (index) await menuTexts(page, MODEL_TRIGGER, "opening the model list");
		await click(
			page,
			MENU_ITEM,
			`${escapeRegExp(model)}$`,
			`choosing ${model}`,
		);
		await page.sleep(0.6);
		const ratios = await menuTexts(page, RATIO_TRIGGER, "opening the ratios");
		const current = (
			await page.evaluate(inPage.labels, `${OVERLAY}button`)
		).find((l) => l.aria.startsWith("Aspect ratio"));
		await click(
			page,
			MENU_ITEM,
			`(^|\\D)${current.aria.match(/\d+:\d+/)[0]}(?!\\d)`,
			"closing the ratios",
		);
		await page.sleep(0.4);
		const radios = (await page.evaluate(inPage.labels, RADIO)).map(
			(l) => l.text,
		);
		rows.push({
			model,
			default: model === best,
			resolutions: radios.filter((t) => /^\d+k$/i.test(t)),
			thinking: radios.filter((t) => /^(low|medium|high)$/i.test(t)),
			ratios: ratios.map((text) => text.match(/\d+:\d+/)?.[0]),
		});
	}
	return rows;
}

async function readReferences(value) {
	const whole = String(value ?? "").trim();
	const isFile = async (path) =>
		(await stat(path).catch(() => null))?.isFile() ?? false;
	// A comma inside one file name is not a separator.
	const parts = whole && (await isFile(whole)) ? [whole] : split(whole);
	return Promise.all(
		parts.map(async (part) => {
			if (part.match(UUID)?.[0] === part) return { id: part };
			const path = resolve(part);
			const type = MIME[extname(path).toLowerCase()];
			if (!type || !(await isFile(path)))
				throw new ArgumentError(
					`Reference is not an image file or a Flow image ID: ${part}`,
				);
			return { path, type };
		}),
	);
}

const tileIds = async (page) =>
	(await page.evaluate(inPage.readTiles)).map((tile) => tile.id);

async function uploadReference(page, { path, type }) {
	await toTop(page, TILE); // Uploads appear at the top as well.
	const before = await tileIds(page);
	await page.evaluate(inPage.captureFileInput);
	try {
		await click(
			page,
			"flow-base-prompt-box button",
			"^Add ingredients",
			"opening the upload menu",
		);
		await click(
			page,
			`${OVERLAY}button`,
			"^Upload media$",
			"choosing Upload media",
		);
		await until(page, UI_WAIT, "opening the upload", inPage.hasFileInput);
		const data = await readFile(path);
		for (let at = 0; at < data.length; at += UPLOAD_CHUNK)
			await page.evaluate(
				inPage.addFilePart,
				data.subarray(at, at + UPLOAD_CHUNK).toString("base64"),
			);
		await page.evaluate(inPage.finishFile, basename(path), type);
		await page.evaluate(inPage.attachFiles);
	} finally {
		await page.evaluate(inPage.stopFileInput).catch(() => {});
	}
	const tile = await until(
		page,
		120,
		`uploading ${basename(path)}`,
		inPage.uploadedTile,
		before,
		basename(path),
	);
	await page.evaluate(inPage.closeOverlays);
	return tile.id;
}

export async function uploadImages(page, args) {
	const files = await readReferences(args.files);
	if (!files.length || files.some((file) => file.id))
		throw new ArgumentError("Give one or more image files to upload.");
	const project = await openProject(page, args.project);
	const rows = [];
	for (const file of files)
		rows.push({
			id: await uploadReference(page, file),
			name: basename(file.path),
			project,
		});
	return rows;
}

async function addReferences(page, references) {
	for (const [index, reference] of references.entries()) {
		const id = reference.id ?? (await uploadReference(page, reference));
		if (reference.id) await findTile(page, id);
		await tileAction(page, id, "Add to prompt");
		await until(
			page,
			UI_WAIT,
			"adding a reference to the prompt",
			inPage.hasChips,
			index + 1,
		);
	}
}

const squash = (text) => text.replace(/\s+/g, " ").trim();

async function submit(page, prompt, references) {
	await page.evaluate(inPage.writePrompt, prompt);
	await page.sleep(0.8);
	const state = await page.evaluate(inPage.composerState);
	if (
		squash(state.text) !== squash(prompt) ||
		!state.direct ||
		state.chips !== references ||
		state.busy ||
		!state.canSend
	)
		throw new CommandExecutionError(
			"Flow's prompt box does not match the request; nothing was sent.",
		);
	// Flow ignores scripted clicks here. Enter on the focused button is real input,
	// and unlike a mouse click it cannot land on a panel covering the button.
	const focused = await page.evaluate(inPage.focusSend);
	if (!focused)
		throw new CommandExecutionError(
			"Flow's Send button cannot take focus; nothing was sent.",
		);
	try {
		await page.nativeKeyPress("Enter");
	} catch (error) {
		if (/visible browser page/i.test(error.message))
			throw new CommandExecutionError(
				"Nothing was sent: Chrome accepts real input only in a visible window. Uncover the automation window and use --window foreground.",
			);
		throw new CommandExecutionError(
			`The prompt may have been sent (${error.message}). Check \`images\` before trying again.`,
		);
	}
}

async function waitForImages(
	page,
	{ known, failures, prompt, count, seconds },
) {
	const deadline = Date.now() + seconds * 1000;
	let tiles = [];
	while (Date.now() < deadline) {
		tiles = (await page.evaluate(inPage.readTiles)).filter(
			(tile) =>
				!known.includes(tile.id) &&
				(!tile.prompt || squash(tile.prompt) === squash(prompt)) &&
				!tile.facts.includes("Uploaded image"),
		);
		if (tiles.length >= count) return tiles;
		const failed = await page.evaluate(inPage.readFailures);
		if (
			failed.length > failures &&
			tiles.length + failed.length - failures >= count
		) {
			if (tiles.length) return tiles;
			throw new CommandExecutionError(
				`Flow could not make the image: ${failed[0].slice(0, 200)}`,
			);
		}
		await page.sleep(2);
	}
	if (tiles.length) return tiles;
	throw new CommandExecutionError(
		`The prompt was sent, but Flow showed no image within ${seconds} s. It may still finish: check \`images\` before trying again.`,
	);
}

export async function makeImages(page, args) {
	const prompt = String(args.prompt ?? "").trim();
	if (!prompt) throw new ArgumentError("The prompt is empty.");
	const count = Number(args.count);
	if (!/^\d+:\d+$/.test(args.ratio))
		throw new ArgumentError("--ratio must look like 16:9.");
	const references = await readReferences(args.image);
	const save = args.size !== "none";
	const plan = save && !args["dry-run"] && (await planOutput(args.out, count));
	const project = await openProject(page, args.project);
	await openImageSettings(page);
	const settings = await applySettings(page, args);
	const base = { ...settings, project };
	if (args["dry-run"]) return [{ status: "dry-run", ...base }];
	if (settings.credits > 0 && !args.yes)
		throw new ArgumentError(
			`This would use ${settings.credits} Flow credits. Add --yes to accept; nothing was sent.`,
		);
	await addReferences(page, references);
	// New images appear at the top, which an older reference scrolled away from.
	await toTop(page, TILE);
	const known = await tileIds(page);
	const failures = (await page.evaluate(inPage.readFailures)).length;
	await submit(page, prompt, references.length);
	const tiles = await waitForImages(page, {
		known,
		failures,
		prompt,
		count,
		seconds: Number(args.wait),
	});
	const rows = [];
	for (const { id, name } of tiles) {
		const row = { status: "generated", id, ...base };
		if (save)
			try {
				const buffer = await fetchImage(page, id, args.size);
				const meta = { id, name, size: args.size };
				Object.assign(row, await saveImage(buffer, plan, meta), {
					status: "saved",
				});
			} catch (error) {
				// The image exists in Flow: report it, so nobody generates it twice.
				row.error = `${error.message} Retry with: vexy-flow download ${id} --project ${project}`;
			}
		rows.push(row);
	}
	return rows;
}

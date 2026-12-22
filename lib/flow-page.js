// this_file: lib/flow-page.js
// Functions that run inside the Google Flow page. OpenCLI serializes each one,
// so they must stay closure-free. Flow is an Angular app: custom elements and
// ARIA labels are steadier than its generated class names.

// "login", "missing", "ready", or "" while the page is still loading.
export function pageStatus(selector) {
	if (/^accounts\.google\./.test(location.hostname)) return "login";
	if (location.pathname === "/404") return "missing";
	return document.querySelector(selector) ? "ready" : "";
}

// Click the first enabled match whose label matches. Icon ligatures such as
// "download" sit in mat-icon elements, so they are left out of the label.
export function clickLabel(selector, source) {
	const label = (el) => {
		const copy = el.cloneNode(true);
		for (const icon of copy.querySelectorAll("mat-icon")) icon.remove();
		return copy.textContent.replace(/\s+/g, " ").trim();
	};
	const wanted = new RegExp(source, "i");
	const hit = [...document.querySelectorAll(selector)].find(
		(el) =>
			!el.hidden &&
			!el.disabled &&
			el.getAttribute("aria-disabled") !== "true" &&
			(wanted.test(label(el)) ||
				wanted.test(el.getAttribute("aria-label") ?? "")),
	);
	hit?.click();
	return Boolean(hit);
}

export function labels(selector) {
	return [...document.querySelectorAll(selector)].map((el) => {
		const copy = el.cloneNode(true);
		for (const icon of copy.querySelectorAll("mat-icon")) icon.remove();
		return {
			text: copy.textContent.replace(/\s+/g, " ").trim(),
			aria: el.getAttribute("aria-label") ?? "",
			checked: el.getAttribute("aria-checked") === "true",
		};
	});
}

export function exists(selector) {
	return document.querySelector(selector) !== null;
}

export function isGone(selector) {
	return document.querySelector(selector) === null;
}

export function overlayMatch(source) {
	const text = document.querySelector(".cdk-overlay-container")?.innerText;
	return text?.match(new RegExp(source, "i"))?.[0] ?? "";
}

export function closeOverlays() {
	for (const el of [
		...document.querySelectorAll(".cdk-overlay-backdrop"),
	].reverse())
		el.click();
}

export function readProjects() {
	return [
		...document.querySelectorAll('flow-project-card a[href*="/project/"]'),
	].map((a) => ({
		id: a.pathname.split("/project/")[1],
		title: (a.getAttribute("aria-label") ?? "").replace(/^[^:]*:\s*/, ""),
		url: a.href,
	}));
}

// Every loaded image tile, with the facts Flow prints beside its batch.
export function readTiles() {
	return [
		...document.querySelectorAll("flow-image-tile img[data-media-id]"),
	].map((img) => {
		const tile = img.closest("flow-image-tile");
		let batch = tile.parentElement;
		while (batch && !batch.querySelector("flow-batch-info"))
			batch = batch.parentElement;
		const infos = batch?.querySelectorAll("flow-batch-info") ?? [];
		const facts = [];
		// More than one panel means this tile has none of its own.
		if (infos.length === 1) {
			const walker = document.createTreeWalker(infos[0], NodeFilter.SHOW_TEXT);
			while (walker.nextNode()) {
				const text = walker.currentNode.textContent.trim();
				if (
					text &&
					!walker.currentNode.parentElement.closest(
						"mat-icon, button, flow-expandable-prompt",
					)
				)
					facts.push(text);
			}
		}
		return {
			id: img.dataset.mediaId,
			name:
				tile
					.querySelector("flow-tile-hover-footer button")
					?.getAttribute("aria-label") ?? "",
			prompt:
				infos.length === 1
					? (infos[0].querySelector(".prompt-text")?.textContent.trim() ?? "")
					: "",
			facts,
		};
	});
}

export function scrollToTop(selector) {
	let el = document.querySelector(selector);
	while (el && !(el.scrollHeight > el.clientHeight + 4 && el.scrollTop > 0))
		el = el.parentElement;
	if (!el) return false;
	el.scrollTop = 0;
	return true;
}

// Scroll whatever holds the grid; false once it is already at the end.
export function scrollGrid(selector) {
	let el = document.querySelector(selector);
	while (el && !(el.scrollHeight > el.clientHeight + 4 && el.scrollTop >= 0)) {
		el = el.parentElement;
	}
	el ??= document.scrollingElement;
	const before = el.scrollTop;
	el.scrollTop += Math.max(300, el.clientHeight * 0.8);
	return el.scrollTop > before;
}

export function openTileMenu(id) {
	const tile = document
		.querySelector(`img[data-media-id="${id}"]`)
		?.closest("flow-image-tile");
	const button = tile?.querySelector('button[aria-label="More options"]');
	button?.click();
	return Boolean(button);
}

// Keep the file Flow is about to save, instead of letting Chrome download it.
export function captureDownloads(id) {
	globalThis.__vexyFlow?.restore();
	const create = URL.createObjectURL;
	const click = HTMLAnchorElement.prototype.click;
	const blobs = new Map();
	const state = {
		blob: null,
		error: "",
		pending: false,
		restore() {
			URL.createObjectURL = create;
			HTMLAnchorElement.prototype.click = click;
			delete globalThis.__vexyFlow;
		},
	};
	URL.createObjectURL = (object) => {
		const url = create.call(URL, object);
		blobs.set(url, object);
		return url;
	};
	HTMLAnchorElement.prototype.click = function () {
		// Flow ends file names with the image's first 8 ID digits. Ignore a late
		// file from an earlier request.
		const owner = this.download.match(/_([0-9a-f]{8})(?=[_.]|$)/i)?.[1];
		if (owner && !id.startsWith(owner)) return;
		if (blobs.has(this.href)) {
			state.blob = blobs.get(this.href);
		} else if (this.hasAttribute("download")) {
			state.pending = true;
			fetch(this.href)
				.then((r) => (r.ok ? r.blob() : Promise.reject(`HTTP ${r.status}`)))
				.then((b) => {
					state.blob = b;
				})
				.catch((e) => {
					state.error = String(e);
				});
		} else {
			click.call(this);
		}
	};
	globalThis.__vexyFlow = state;
}

// Size of the captured file, or the message Flow showed instead of one.
export function captureStatus() {
	const { blob, error } = globalThis.__vexyFlow ?? {
		error: "the Flow page was reloaded",
	};
	if (blob) return { size: blob.size };
	if (error) return { error };
	const notice = [
		...document.querySelectorAll(
			"mat-snack-bar-container, flow-snackbar, .cdk-overlay-container [role=alert], .cdk-overlay-container [aria-live]",
		),
	]
		.map((el) => el.textContent.replace(/\s+/g, " ").trim())
		.find((text) =>
			/fail|error|wrong|unable|couldn.t|can.t|try again/i.test(text),
		);
	return notice ? { error: notice } : null;
}

// Sizes in the open Download submenu, or just "Original" when Flow has none and
// started the download straight away.
export function downloadSizes(selector) {
	const sizes = [...document.querySelectorAll(selector)]
		.map((el) => el.textContent.replace(/\s+/g, " ").trim())
		.filter((text) => /^\d+K/i.test(text))
		.map((text) => text.replace(/^(\d+K)\s*/i, "$1 "));
	if (sizes.length) return sizes;
	const { blob, pending } = globalThis.__vexyFlow;
	return blob || pending ? ["Original"] : null;
}

export async function readCapture(start, end) {
	const buffer = await globalThis.__vexyFlow.blob
		.slice(start, end)
		.arrayBuffer();
	const bytes = new Uint8Array(buffer);
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

export function stopCapture() {
	globalThis.__vexyFlow?.restore();
}

// Flow opens the system file dialog from an <input type=file>. Hold on to the
// input so files can be attached without that dialog.
export function captureFileInput() {
	const proto = HTMLInputElement.prototype;
	const { click, showPicker } = proto;
	const state = { input: null, parts: [], files: [] };
	const grab = (original) =>
		function (...args) {
			if (this.type !== "file") return original.apply(this, args);
			state.input = this;
		};
	proto.click = grab(click);
	proto.showPicker = grab(showPicker);
	state.restore = () => {
		proto.click = click;
		proto.showPicker = showPicker;
		delete globalThis.__vexyUpload;
	};
	globalThis.__vexyUpload = state;
}

export function hasFileInput() {
	return Boolean(globalThis.__vexyUpload?.input);
}

export function addFilePart(base64) {
	globalThis.__vexyUpload.parts.push(
		Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
	);
}

export function finishFile(name, type) {
	const state = globalThis.__vexyUpload;
	state.files.push(new File(state.parts, name, { type }));
	state.parts = [];
}

export function attachFiles() {
	const { input, files } = globalThis.__vexyUpload;
	const transfer = new DataTransfer();
	for (const file of files) transfer.items.add(file);
	input.files = transfer.files;
	input.dispatchEvent(new Event("change", { bubbles: true }));
	return input.files.length;
}

export function stopFileInput() {
	globalThis.__vexyUpload?.restore();
}

// The new tile an upload became, once Flow has given it an ID.
export function uploadedTile(known, name) {
	return (
		[...document.querySelectorAll("flow-image-tile")]
			.map((el) => ({
				id: el.querySelector("img[data-media-id]")?.dataset.mediaId,
				name: el
					.querySelector("flow-tile-hover-footer button")
					?.getAttribute("aria-label"),
			}))
			.find((t) => t.id && t.name === name && !known.includes(t.id)) ?? null
	);
}

export function hasChips(count) {
	return (
		document.querySelectorAll("flow-base-prompt-box flow-ingredient-chip")
			.length === count
	);
}

// Paste rather than type, so "/" and "@" in a prompt do not open pickers.
export function writePrompt(text) {
	const box = document.querySelector(
		"flow-base-prompt-box [contenteditable=true]",
	);
	box.focus();
	getSelection().selectAllChildren(box);
	const data = new DataTransfer();
	data.setData("text/plain", text);
	box.dispatchEvent(
		new ClipboardEvent("paste", {
			clipboardData: data,
			bubbles: true,
			cancelable: true,
		}),
	);
}

// "/" in an empty prompt box offers direct generation, which skips the agent.
export function openDirectMenu() {
	const box = document.querySelector(
		"flow-base-prompt-box [contenteditable=true]",
	);
	box.focus();
	getSelection().selectAllChildren(box);
	document.execCommand("insertText", false, "/");
}

export function focusSend() {
	const button = document.querySelector("flow-generate-icon-button button");
	button?.focus();
	return Boolean(button) && document.activeElement === button;
}

// Messages Flow shows when a generation is refused or fails.
export function readFailures() {
	return [
		...document.querySelectorAll(
			"flow-tile-container, mat-snack-bar-container, flow-snackbar",
		),
	]
		.map((el) => el.innerText.replace(/\s+/g, " ").trim())
		.filter((text) =>
			/\bfailed\b|violat|unusual activity|couldn.t generate|went wrong/i.test(
				text,
			),
		);
}

export function composerState() {
	const box = document.querySelector("flow-base-prompt-box");
	const send = box.querySelector("flow-generate-icon-button button");
	return {
		text: box.querySelector("[contenteditable=true]")?.innerText ?? "",
		direct: Boolean(box.querySelector("flow-direct-command-chip")),
		chips: box.querySelectorAll("flow-ingredient-chip").length,
		busy: box.querySelectorAll('[aria-busy="true"]').length,
		canSend: Boolean(send && !send.disabled),
	};
}

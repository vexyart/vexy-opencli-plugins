// this_file: lib/midjourney-styles.js
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	ArgumentError,
	AuthRequiredError,
	CommandExecutionError,
} from "@jackwener/opencli/errors";

const host = "www.midjourney.com";

// Explore virtualizes its cards. Read the loaded feed, never the visible subset.
export function readLikedStyles() {
	if (location.hostname !== "www.midjourney.com") return "login";
	const panel = document.getElementById("pageScroll");
	if (!panel)
		return document.querySelector("input[type=password]") ? "login" : null;
	const key = Object.keys(panel).find((k) => k.startsWith("__reactFiber"));
	let node = panel[key];
	while (node && node.memoizedProps?.filter?.tab !== "styles_likes")
		node = node.return;
	if (!node) return null;
	// After pagination the DOM can still point at the previous React tree.
	let root = node;
	while (root.return) root = root.return;
	if (node.alternate && root.stateNode?.current === root.alternate)
		node = node.alternate;
	const { jobs, userInfo, filter } = node.memoizedProps;
	if (filter?.tab !== "styles_likes") return null;
	if (userInfo?.status !== "authenticated") return null;
	if (!panel.textContent.includes("That's all we have")) {
		panel.scrollTop = panel.scrollHeight;
		return null;
	}
	if (
		!Array.isArray(jobs) ||
		!jobs.every((j) => j.isStyleJob && j.liked_by_user)
	)
		return null;
	return jobs.map(({ id, formatted_sref }) => ({ id, sref: formatted_sref }));
}

function styleRow({ id, sref }) {
	if (
		typeof sref !== "string" ||
		!/^\d{1,10}$/.test(sref) ||
		id !== "0_" + sref
	)
		throw new CommandExecutionError(
			"Unrecognized Midjourney style identifier.",
		);
	const previews = [
		"grid_4x2_640",
		"portrait_384",
		"landscape_384",
		"still_life_384",
	];
	return {
		sref,
		style_id: id,
		url: `https://${host}/styles/${id}`,
		images: previews.map(
			(name) => `https://cdn.midjourney.com/styles_v8/${id}/${name}_N.webp`,
		),
	};
}

const shared = {
	site: "vexy-midjourney",
	access: "read",
	domain: host,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};

cli({
	...shared,
	name: "liked-styles",
	description: "List My Liked Styles with sref codes and preview images",
	args: [
		{
			name: "limit",
			type: "int",
			default: 0,
			help: "Maximum styles (0 = all)",
		},
	],
	columns: ["sref", "style_id", "url", "images"],
	async func(page, { limit }) {
		if (!Number.isSafeInteger(limit) || limit < 0)
			throw new ArgumentError("limit must be a non-negative integer");
		await page.goto(`https://${host}/explore?tab=styles_likes`);
		for (let i = 0; i < 60; i++) {
			const rows = await page.evaluate(readLikedStyles);
			if (rows === "login") throw new AuthRequiredError(host);
			if (Array.isArray(rows))
				return rows.slice(0, limit || rows.length).map(styleRow);
			await page.wait({ time: 0.5 });
		}
		throw new CommandExecutionError(
			"Could not verify the full My Liked Styles feed. Check sign-in and page layout.",
		);
	},
});

// The CDN serves these previews to the Explore page. Never forward cookies to Node.
export async function fetchStyleImages(urls) {
	if (location.origin !== "https://www.midjourney.com")
		throw new Error("Open Midjourney first.");
	const previews = await Promise.all(
		urls.map(async (url) => {
			const response = await fetch(url, {
				signal: AbortSignal.timeout(15000),
				redirect: "error",
			});
			if (response.status === 404 || response.status === 410) return null;
			if (!response.ok || response.headers.get("content-type") !== "image/webp")
				throw new Error(
					"Missing WebP style preview (HTTP " + response.status + ")",
				);
			const data = new Uint8Array(await response.arrayBuffer());
			if (!data.length || data.length > 2 * 1024 * 1024)
				throw new Error("Unexpected preview size.");
			let binary = "";
			for (let i = 0; i < data.length; i += 32768)
				binary += String.fromCharCode(...data.subarray(i, i + 32768));
			return btoa(binary);
		}),
	);
	return previews.includes(null) ? [] : previews;
}

cli({
	...shared,
	name: "style-images",
	description: "Read four WebP previews per style as base64 in image URL order",
	args: [
		{
			name: "sref",
			required: true,
			type: "string",
			help: "One to five comma-separated numeric style codes",
		},
	],
	columns: ["sref", "images", "image_data"],
	async func(page, { sref }) {
		if (typeof sref !== "string" || !/^\d{1,10}(,\d{1,10}){0,4}$/.test(sref))
			throw new ArgumentError("Expected one to five numeric style codes.");
		await page.goto(`https://${host}/explore?tab=styles_likes`);
		const rows = [];
		for (const code of sref.split(",")) {
			const { images } = styleRow({ id: "0_" + code, sref: code });
			const image_data = await page.evaluate(fetchStyleImages, images);
			rows.push({ sref: code, images, image_data });
		}
		return rows;
	},
});

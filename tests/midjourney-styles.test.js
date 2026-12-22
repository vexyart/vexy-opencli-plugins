// this_file: tests/midjourney-styles.test.js
import { runInNewContext } from "node:vm";
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

await import("../vexy-midjourney.js");
const command = definitions.get("vexy-midjourney/liked-styles");
const style = (sref) => ({ sref, id: "0_" + sref });
function run(pages, limit = 0) {
	return command.func(
		{
			async goto(url) {
				expect(url).toBe("https://www.midjourney.com/explore?tab=styles_likes");
			},
			async wait() {},
			async evaluate() {
				return pages.shift() ?? null;
			},
		},
		{ limit },
	);
}

test("liked styles waits for the full list and returns only style data", async () => {
	expect(command.access).toBe("read");
	const rows = await run([null, [style("1"), style("2")]]);
	expect(rows.map((r) => r.sref)).toEqual(["1", "2"]);
	expect(rows[0].images).toHaveLength(4);
	expect(rows[0].images[0]).toBe(
		"https://cdn.midjourney.com/styles_v8/0_1/grid_4x2_640_N.webp",
	);
	expect(await run([[]])).toEqual([]);
	expect(await run([[style("1"), style("2")]], 1)).toEqual(rows.slice(0, 1));
});
test("reject a login, stalled page, malformed ID, and invalid limit", async () => {
	await expect(run(["login"])).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
	await expect(run([])).rejects.toMatchObject({ code: "COMMAND_EXEC" });
	await expect(run([[style("../")]])).rejects.toThrow();
	await expect(run([], -1)).rejects.toMatchObject({ code: "ARGUMENT" });
});

test("style images only fetch generated CDN URLs for numeric codes", async () => {
	const images = definitions.get("vexy-midjourney/style-images");
	const page = {
		async goto() {},
		async evaluate(fn, urls) {
			expect(
				urls.every((u) =>
					u.startsWith("https://cdn.midjourney.com/styles_v8/0_42/"),
				),
			).toBe(true);
			return urls.map(() => "aGk=");
		},
	};
	const [row] = await images.func(page, { sref: "42" });
	expect(row.sref).toBe("42");
	expect(row.image_data).toEqual(Array(4).fill("aGk="));
	for (const sref of ["", "../1", "https://example.org", "1,2,3,4,5,6"])
		await expect(images.func(page, { sref })).rejects.toMatchObject({
			code: "ARGUMENT",
		});
});

test("the browser reader waits for pagination and uses current liked styles only", async () => {
	const { readLikedStyles } = await import("../lib/midjourney-styles.js");
	const props = {
		filter: { tab: "styles_likes" },
		userInfo: { status: "authenticated" },
		jobs: [],
	};
	const current = {
		memoizedProps: {
			...props,
			jobs: [
				{
					isStyleJob: true,
					liked_by_user: true,
					id: "0_1",
					formatted_sref: "1",
				},
			],
		},
	};
	const panel = {
		textContent: "Loading",
		scrollHeight: 900,
		__reactFiberTest: {
			memoizedProps: props,
			alternate: current,
			stateNode: { current },
		},
	};
	const read = () =>
		runInNewContext(`(${readLikedStyles})()`, {
			location: { hostname: "www.midjourney.com" },
			document: { getElementById: () => panel },
		});
	expect(read()).toBeNull();
	expect(panel.scrollTop).toBe(900);
	panel.textContent = "That's all we have";
	expect(read()).toEqual([style("1")]);
	current.memoizedProps.jobs[0].liked_by_user = false;
	expect(read()).toBeNull();
});
test("browser fetch checks MIME and converts previews in order", async () => {
	const { fetchStyleImages } = await import("../lib/midjourney-styles.js");
	const read = runInNewContext(`(${fetchStyleImages})`, {
		location: { origin: "https://www.midjourney.com" },
		AbortSignal,
		btoa,
		fetch: async (url) =>
			new Response(url, {
				status: Number(url) || 200,
				headers: { "content-type": url === "bad" ? "text/html" : "image/webp" },
			}),
	});
	expect(await read(["a", "b"])).toEqual(["YQ==", "Yg=="]);
	expect(await read(["a", "404"])).toEqual([]);
	expect(await read(["410"])).toEqual([]);
	await expect(read(["403"])).rejects.toThrow("HTTP 403");
	await expect(read(["bad"])).rejects.toThrow("Missing WebP");
});

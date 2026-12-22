// this_file: tests/midjourney-metadata.test.js
import { expect, test } from "bun:test";
import { definitions } from "./opencli-fixture.js";

await import("../vexy-midjourney.js");
const metadata = definitions.get("vexy-midjourney/job-metadata");
const id = "12345678-0000-4000-8000-0123456789ab";
const job = {
	id,
	full_command: "/imagine prompt:   sunset --ar 3:2",
	enqueue_time: "2025-03-05T05:30:01+01:00",
	username_v2: "Artist",
	batch_size: 4,
	user_id: "private",
};

function read(rows, value = id) {
	return metadata.func(
		{
			async fetchJson(url, options) {
				expect(url).toBe("/api/job-status");
				expect(options.body.jobIds).toEqual([id]);
				expect(options.headers["X-CSRF-Protection"]).toBe("1");
				return rows;
			},
		},
		{ job: value },
	);
}

test("metadata exposes only the requested image fields", async () => {
	expect(metadata.access).toBe("read");
	expect(await read([{ ...job, id: "other" }, job])).toEqual([
		{
			job_id: id,
			full_command: job.full_command,
			prompt: "sunset --ar 3:2",
			enqueue_time: "2025-03-05T04:30:01.000Z",
			username: "Artist",
			batch_size: 4,
		},
	]);
	const [empty] = await read([
		{ ...job, full_command: null, username_v2: null },
	]);
	expect(empty.username).toBe("");
	expect(empty.prompt).toBe("");
});

test("reject malformed IDs, missing jobs and invalid batch sizes or dates", async () => {
	await expect(read([], "../")).rejects.toMatchObject({ code: "ARGUMENT" });
	await expect(read([])).rejects.toMatchObject({ code: "EMPTY_RESULT" });
	for (const rows of [
		null,
		[{ ...job, batch_size: 0 }],
		[{ ...job, enqueue_time: null }],
		[{ ...job, enqueue_time: true }],
		[{ ...job, enqueue_time: "oops" }],
	]) {
		await expect(read(rows)).rejects.toMatchObject({ code: "COMMAND_EXEC" });
	}
});

test("preserve words that look like the imagine command", async () => {
	for (const [full_command, expected] of [
		["imagined city", "imagined city"],
		["Imagine a forest", "Imagine a forest"],
		["/imagined city", "/imagined city"],
		["/imagine a forest", "a forest"],
		["imagine prompt: city", "city"],
	]) {
		const [row] = await read([{ ...job, full_command }]);
		expect(row.prompt).toBe(expected);
		expect(row.full_command).toBe(full_command);
	}
});

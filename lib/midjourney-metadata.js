// this_file: lib/midjourney-metadata.js

import {
	ArgumentError,
	CommandExecutionError,
	EmptyResultError,
} from "@jackwener/opencli/errors";
import { cli, Strategy } from "@jackwener/opencli/registry";

cli({
	site: "vexy-midjourney",
	name: "job-metadata",
	description:
		"Read a job's prompt, creator and creation time for PNG metadata",
	access: "read",
	domain: "www.midjourney.com",
	strategy: Strategy.COOKIE,
	navigateBefore: "https://www.midjourney.com/imagine",
	defaultWindowMode: "background",
	args: [
		{
			name: "job",
			type: "string",
			required: true,
			help: "Midjourney job UUID",
		},
	],
	columns: [
		"job_id",
		"prompt",
		"full_command",
		"username",
		"enqueue_time",
		"batch_size",
	],
	async func(page, { job }) {
		if (
			typeof job !== "string" ||
			!/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(job)
		)
			throw new ArgumentError("Expected a Midjourney job UUID.");
		const id = job.toLowerCase();
		// OpenCLI's status command omits the original prompt and creator.
		const rows = await page.fetchJson("/api/job-status", {
			method: "POST",
			headers: { "X-CSRF-Protection": "1", "Content-Type": "application/json" },
			body: { jobIds: [id], _frontend_source: "opencli_adapter" },
		});
		if (!Array.isArray(rows))
			throw new CommandExecutionError("Malformed Midjourney status response.");
		const row = rows.find((item) => item?.id === id);
		if (!row) throw new EmptyResultError("job-metadata", "Job not found.");
		const { full_command, batch_size, enqueue_time } = row;
		const username = row.username_v2 || row.display_name || "";
		if (
			typeof (full_command ?? "") !== "string" ||
			typeof username !== "string" ||
			!Number.isInteger(batch_size) ||
			batch_size < 1 ||
			(typeof enqueue_time !== "string" && typeof enqueue_time !== "number") ||
			!Number.isFinite(new Date(enqueue_time).getTime())
		)
			throw new CommandExecutionError("Invalid Midjourney job metadata.");
		return [
			{
				job_id: id,
				prompt: (full_command ?? "")
					.replace(
						/^\s*(?:\/imagine\b(?:\s+prompt\s*:)?|imagine\s+prompt\s*:)\s*/i,
						"",
					)
					.replace(/\s+/g, " ")
					.trim(),
				full_command: full_command ?? "",
				username,
				enqueue_time: new Date(enqueue_time).toISOString(),
				batch_size,
			},
		];
	},
});

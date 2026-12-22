// this_file: vexy-flow.js
// Google Flow images: list, make, and download up to 8K (lib/flow.js).
import { cli, Strategy } from "@jackwener/opencli/registry";
import {
	downloadImages,
	FLOW_HOST,
	listImages,
	listModels,
	listProjects,
	makeImages,
	readCredits,
	SIZES,
	uploadImages,
} from "./lib/flow.js";

const timeout = {
	name: "timeout",
	type: "int",
	default: 900,
	help: "Command timeout in seconds",
};
const project = {
	name: "project",
	help: "Flow project ID or URL (default: the most recently used project)",
};
const out = {
	name: "out",
	default: ".",
	help: "Existing folder, or a new file path for one image",
};
const shared = {
	site: "vexy-flow",
	access: "read",
	domain: FLOW_HOST,
	strategy: Strategy.COOKIE,
	navigateBefore: false,
	defaultWindowMode: "background",
};

cli({
	...shared,
	name: "projects",
	description: "List Google Flow projects, most recent first",
	args: [
		{ name: "limit", type: "int", default: 20, help: "Most projects to list" },
		timeout,
	],
	columns: ["id", "title", "url"],
	func: (page, args) => listProjects(page, args),
});

cli({
	...shared,
	name: "images",
	description: "List the images in a Google Flow project, newest first",
	args: [
		project,
		{ name: "limit", type: "int", default: 50, help: "Most images to list" },
		timeout,
	],
	columns: ["id", "kind", "name", "model", "size", "ratio", "created"],
	func: (page, args) => listImages(page, args),
});

cli({
	...shared,
	name: "models",
	description: "List Flow's image models with their sizes and aspect ratios",
	args: [project, timeout],
	columns: ["model", "default", "resolutions", "thinking", "ratios"],
	func: (page, args) => listModels(page, args),
});

cli({
	...shared,
	name: "credits",
	description: "Read the Google Flow credit balance",
	args: [timeout],
	columns: ["credits", "resets"],
	func: (page) => readCredits(page),
});

cli({
	...shared,
	name: "download",
	description: "Save Flow images at original, 2K, 4K or 8K size",
	example:
		"opencli --profile <profile> vexy-flow download <image-id> --size 8k --out ~/Pictures",
	args: [
		{
			name: "ids",
			positional: true,
			required: true,
			help: "Image IDs from `images`, separated by commas",
		},
		{
			name: "size",
			default: "4k",
			choices: SIZES,
			help: "Larger sizes than the original are upscaled by Flow",
		},
		project,
		out,
		timeout,
	],
	columns: ["id", "size", "width", "height", "bytes", "path"],
	func: (page, args) => downloadImages(page, args),
});

cli({
	...shared,
	name: "upload",
	access: "write",
	description: "Upload image files to a Google Flow project",
	args: [
		{
			name: "files",
			positional: true,
			required: true,
			help: "Image files, separated by commas",
		},
		project,
		timeout,
	],
	columns: ["id", "name", "project"],
	func: (page, args) => uploadImages(page, args),
});

cli({
	...shared,
	name: "image",
	access: "write",
	// Flow's Send button needs real input, which Chrome only gives a visible tab.
	defaultWindowMode: "foreground",
	description:
		"Make images in Google Flow from a prompt and optional references",
	example:
		'opencli --profile <profile> vexy-flow image "Redraw in indigo" --image in.jpg --ratio 16:9 --size 4k',
	args: [
		{ name: "prompt", positional: true, required: true, help: "Prompt text" },
		{
			name: "image",
			help: "Reference image files or Flow image IDs, separated by commas",
		},
		{
			name: "model",
			help: "Model name (default: the newest full Nano Banana)",
		},
		{ name: "ratio", default: "16:9", help: "Aspect ratio; see `models`" },
		{
			name: "resolution",
			help: "Size to generate at, such as 1k (default: the largest offered)",
		},
		{
			name: "thinking",
			help: "Thinking level: low, medium or high (default: the highest offered)",
		},
		{
			name: "count",
			type: "int",
			default: 1,
			choices: [1, 2, 3, 4],
			help: "Images to make",
		},
		{
			name: "size",
			default: "4k",
			choices: [...SIZES, "none"],
			help: "Size to save; none leaves the images in Flow",
		},
		project,
		out,
		{
			name: "wait",
			type: "int",
			default: 300,
			help: "Seconds to wait for the images",
		},
		{
			name: "yes",
			type: "bool",
			default: false,
			help: "Accept a cost in Flow credits",
		},
		{
			name: "dry-run",
			type: "bool",
			default: false,
			help: "Apply and report the settings without uploading or generating",
		},
		timeout,
	],
	columns: ["status", "id", "model", "width", "height", "path", "error"],
	func: (page, args) => makeImages(page, args),
});

import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { encodeImageQOmggif } from "./lib/rgba.mjs";

if (process.env.WTFGIF_COLD_RGBA_WORKER !== "1") {
	throw new Error("cold-rgba-worker.mjs must be launched by cold-rgba.mjs");
}

const implementation = process.argv[2];
const alphaThreshold = Math.trunc(
	Number(process.env.BENCH_ALPHA_THRESHOLD ?? 179),
);
if (
	!Number.isInteger(alphaThreshold) ||
	alphaThreshold < 0 ||
	alphaThreshold > 255
) {
	throw new Error(
		"BENCH_ALPHA_THRESHOLD must be an integer from 0 through 255",
	);
}

const fixtureName = process.env.BENCH_COLD_RGBA_FIXTURE ?? "real";

function makeStressFixture(width, height, frameCount) {
	const rgba = new Uint8Array(width * height * frameCount * 4);
	let output = 0;
	for (let frame = 0; frame < frameCount; frame += 1) {
		for (let y = 0; y < height; y += 1) {
			for (let x = 0; x < width; x += 1) {
				const texture =
					((x * 13 + y * 17 + frame * 29) ^ ((x * y + frame * 101) >>> 2)) & 31;
				rgba[output++] =
					(Math.round((x * 255) / Math.max(1, width - 1)) +
						frame * 19 +
						texture) &
					255;
				rgba[output++] =
					(Math.round((y * 255) / Math.max(1, height - 1)) +
						frame * 31 +
						(texture << 1)) &
					255;
				rgba[output++] =
					(Math.round(((x + y) * 127) / Math.max(1, width + height - 2)) +
						frame * 47 +
						texture * 3) &
					255;
				rgba[output++] = 255;
			}
		}
	}
	return { width, height, frameCount, rgba };
}

const initializedFirst = process.env.BENCH_INITIALIZED_FIRST === "1";
const recordPhases = process.env.BENCH_PHASES === "1";
let started = performance.now();
const coldStarted = started;
const fixture =
	fixtureName === "stress"
		? makeStressFixture(512, 512, 10)
		: {
				width: 128,
				height: 128,
				frameCount: 8,
				rgba: new Uint8Array(
					readFileSync(
						new URL(
							"../../test/rgba/makeemoji-128x128x8.rgba",
							import.meta.url,
						),
					),
				),
			};
const { width, height, frameCount, rgba } = fixture;
const fixtureReady = recordPhases ? performance.now() : 0;

let output;
let imported = 0;
let initialized = 0;
if (implementation === "baseline") {
	const [{ GifWriter }, { default: ImageQ }] = await Promise.all([
		import("omggif"),
		import("image-q"),
	]);
	if (initializedFirst) started = performance.now();
	output = encodeImageQOmggif(
		ImageQ,
		GifWriter,
		{ ...fixture, delay: 10 },
		alphaThreshold,
	);
} else if (implementation === "wtfgif") {
	const entry =
		process.env.BENCH_WTFFIG_ENTRY === "encode"
			? "../../dist/encode.mjs"
			: "../../dist/index.mjs";
	const { encodeRgbaGifFrames, initializeWasmGlobally } = await import(entry);
	if (recordPhases) imported = performance.now();
	await initializeWasmGlobally();
	if (recordPhases) initialized = performance.now();
	if (initializedFirst) started = performance.now();
	output = encodeRgbaGifFrames({
		alphaThreshold,
		delay: 10,
		frameCount,
		frames: rgba,
		height,
		loop: 0,
		mode: "fastest",
		width,
	});
} else {
	throw new Error(`Unknown implementation: ${implementation}`);
}

const completed = performance.now();

process.stdout.write(
	JSON.stringify({
		elapsedMs: completed - started,
		outputBytes: output.length,
		...(recordPhases && implementation === "wtfgif"
			? {
					phases: {
						fixtureMs: fixtureReady - coldStarted,
						importMs: imported - fixtureReady,
						initializeMs: initialized - imported,
						encodeMs: completed - initialized,
						totalMs: completed - coldStarted,
					},
				}
			: {}),
	}),
);

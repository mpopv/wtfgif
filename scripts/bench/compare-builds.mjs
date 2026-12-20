// Compare built packages without loading a second encoder into a timed process.
// node scripts/bench/compare-builds.mjs builds.json results.json
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { root } from "../lib/paths.mjs";
import { withTemporaryDirectorySync } from "../lib/temporary.mjs";
import {
	ALPHA_THRESHOLD,
	compressionProbes,
	loadBenchmarkCorpus,
	sha256,
} from "./lib/corpus.mjs";
import {
	decodeCompositedGif,
	median,
	validateAndMeasure,
} from "./lib/metrics.mjs";
import { assertStableOutput, runJsonWorker } from "./lib/process.mjs";

const [config, destination] = process.argv.slice(2);
const {
	builds,
	iterations = 11,
	fixtures,
	anchorIterations = iterations,
} = JSON.parse(readFileSync(config));
const worker = join(root, "scripts/bench/compare-worker.mjs");
const names = Object.keys(builds);
for (const n of [iterations, anchorIterations])
	assert(Number.isSafeInteger(n) && n > 0);
assert(names.length >= 2);
const results = [];
const variants = {};
for (const [name, { dist, entry = "encode", options = {} }] of Object.entries(
	builds,
)) {
	assert(["encode", "index"].includes(entry));
	const allowed = ["mode", "independentFrames", "mapping"];
	if (entry === "index") {
		allowed.push("paletteMode", "quantization", "delta");
	}
	for (const key of Object.keys(options)) {
		assert(allowed.includes(key), `Unsupported ${entry} option: ${key}`);
	}
	const path = resolve(dist, `${entry}.mjs`);
	const wasm = resolve(
		dist,
		entry === "encode" ? "wasm-quality-simd" : "wasm-core-simd",
		"wtfgif_core_bg.wasm",
	);
	variants[name] = {
		entry,
		options,
		jsSha256: sha256(readFileSync(path)),
		wasmSha256: sha256(readFileSync(wasm)),
	};
}
const source = loadBenchmarkCorpus({
	includeStress: fixtures?.includes("stress-3mp"),
});
if (fixtures) source.push(...compressionProbes());
const corpus = fixtures
	? fixtures.map((id) => source.find((s) => s.id === id))
	: source;
assert(corpus.length && corpus.every(Boolean), "Unknown fixture");
withTemporaryDirectorySync("wtfgif-compare-", (temp) => {
	const input = join(temp, "pixels.rgba"),
		output = join(temp, "output.gif");
	for (const [index, item] of corpus.entries()) {
		const { width, height, frameCount, delay, loop, id } = item;
		writeFileSync(input, item.rgba);
		const frames = Object.fromEntries(names.map((name) => [name, []]));
		const firstOutput = {};
		const count = id === "makeemoji-real" ? anchorIterations : iterations;
		for (let i = 0; i < count; i++) {
			// Rotate the first build and alternate direction to balance ordering effects.
			const start = (index + Math.floor(i / 2)) % names.length;
			const order = [...names.slice(start), ...names.slice(0, start)];
			if (i % 2) order.reverse();
			for (const name of order) {
				const variant = variants[name];
				const options = {
					...variant.options,
					width,
					height,
					frameCount,
					delay: typeof delay === "number" ? delay : undefined,
					loop,
					alphaThreshold: ALPHA_THRESHOLD,
				};
				const params = {
					entry: resolve(builds[name].dist, `${variant.entry}.mjs`),
					input,
					output: i === 0 ? output : undefined,
					options,
					delayArray: typeof delay === "number" ? undefined : Array.from(delay),
				};
				const sample = runJsonWorker({
					worker,
					cwd: root,
					label: `${id}/${name}`,
					args: [JSON.stringify(params)],
				});
				assertStableOutput(frames[name][0], sample, name);
				if (i === 0) {
					firstOutput[name] = readFileSync(output);
					assert.equal(sha256(firstOutput[name]), sample.outputSha256);
				}
				frames[name].push(sample);
			}
		}
		for (const name of names) {
			const samples = frames[name];
			const bytes = firstOutput[name];
			const { psnrDb, ssim } = validateAndMeasure(bytes, item, ALPHA_THRESHOLD);
			const pixelsSha256 = sha256(decodeCompositedGif(bytes).pixels);
			const row = {
				id,
				name,
				rgbaSha256: sha256(item.rgba),
				pixelsSha256,
				psnrDb: Number.isFinite(psnrDb) ? psnrDb : null,
				ssim,
				bytes: bytes.length,
				wasmBytesAfterFirst: samples[0].wasmBytesAfterFirst,
				outputSha256: sha256(bytes),
				initializeMs: median(samples.map((s) => s.initialize)),
				firstMs: median(samples.map((s) => s.first)),
				totalMs: median(samples.map((s) => s.initialize + s.first)),
				warmMs: median(samples.map((s) => median(s.repeats))),
				samplesMs: samples.map((s) => [s.initialize, s.first, ...s.repeats]),
			};
			results.push(row);
			console.log(
				id,
				name,
				...[row.initializeMs, row.firstMs, row.totalMs, row.warmMs].map((v) =>
					v.toFixed(3),
				),
				row.bytes,
				psnrDb.toFixed(3),
				ssim.toFixed(5),
				pixelsSha256.slice(0, 8),
			);
		}
	}
});
writeFileSync(
	destination,
	`${JSON.stringify(
		{
			date: new Date().toISOString(),
			cpu: cpus()[0].model,
			alphaThreshold: ALPHA_THRESHOLD,
			node: process.version,
			variants,
			columns: [
				"load and initialize",
				"first encode",
				"seven repeated encodes after three warmups",
			],
			results,
		},
		null,
		2,
	)}\n`,
);

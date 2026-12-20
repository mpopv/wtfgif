import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { implementations } from "./lib/adapters.mjs";
import { ALPHA_THRESHOLD, loadBenchmarkCorpus } from "./lib/corpus.mjs";

if (process.env.WTFGIF_CORPUS_WORKER !== "1") {
	throw new Error("corpus-worker.mjs must be launched by corpus.mjs");
}

const [implementation, fixtureId] = process.argv.slice(2);
const adapter = implementations[implementation];
if (!adapter) throw new Error(`Unknown implementation: ${implementation}`);

const initializeStarted = performance.now();
const runtime = await adapter.initialize();
const initializeMs = performance.now() - initializeStarted;

const value = loadBenchmarkCorpus({
	includeStress: process.env.BENCH_CORPUS_INCLUDE_STRESS === "1",
}).find((fixture) => fixture.id === fixtureId);
if (!value) throw new Error(`Unknown corpus fixture: ${fixtureId}`);

const benchmarkValue = adapter.frameArrays
	? {
			...value,
			frames: Array.from({ length: value.frameCount }, (_, frame) => {
				const frameByteSize = value.width * value.height * 4;
				return new Uint8Array(
					value.rgba.subarray(
						frame * frameByteSize,
						(frame + 1) * frameByteSize,
					),
				);
			}),
		}
	: value;

const cacheEviction = new Uint8Array(64 * 1024 * 1024);
cacheEviction.fill(1);
const cacheQuiescenceMs = Number(process.env.BENCH_CACHE_QUIESCENCE_MS ?? 0);
await new Promise((resolve) => setTimeout(resolve, cacheQuiescenceMs));

const started = performance.now();
// Synchronous encoders stop the clock without an extra microtask turn.
const result = adapter.encode(benchmarkValue, ALPHA_THRESHOLD);
const bytes = result instanceof Promise ? await result : result;
const milliseconds = performance.now() - started;
const outputSha256 = createHash("sha256").update(bytes).digest("hex");

process.stdout.write(
	JSON.stringify({
		milliseconds,
		initializeMs,
		bytes: bytes.length,
		outputSha256,
		cacheEvictionSink: cacheEviction[cacheEviction.length - 1],
		...(runtime ? { runtime } : {}),
		...(process.env.BENCH_RETURN_OUTPUT === "1"
			? { outputBase64: Buffer.from(bytes).toString("base64") }
			: {}),
	}),
);

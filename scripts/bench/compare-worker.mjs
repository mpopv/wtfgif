// One process, one build, one input. Keep the raw RGBA data outside both timers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { entry, input, output, options, delayArray } = JSON.parse(
	process.argv[2],
);
const data = readFileSync(input);
const stride = options.width * options.height * 4;
if (delayArray) options.delay = new Uint16Array(delayArray);
options.frames = Array.from(
	{ length: options.frameCount },
	(_, i) => new Uint8Array(data.subarray(i * stride, (i + 1) * stride)),
);
const url = pathToFileURL(entry).href;
const start = performance.now();
const codec = await import(url);
await codec.initializeWasmGlobally();
const initialize = performance.now() - start;
const evict = new Uint8Array(64 * 1024 * 1024);
evict.fill(1);
await new Promise((resolve) => setTimeout(resolve, 0));
const ready = performance.now();
const gif = codec.encodeRgbaGifFrames(options);
const first = performance.now() - ready;
// Only the encoder entry point exposes its Wasm memory.
const wasmBytesAfterFirst =
	codec.getWasmCoreModule?.().wasm_memory().buffer.byteLength ?? null;
for (let i = 0; i < 3; i++) codec.encodeRgbaGifFrames(options);
const repeats = [];
let last;
for (let i = 0; i < 7; i++) {
	const begin = performance.now();
	last = codec.encodeRgbaGifFrames(options);
	repeats.push(performance.now() - begin);
}
assert.equal(evict.at(-1), 1);
assert.deepEqual(gif, last);
assert.equal(codec.getWasmStatus().initialized, true);
assert.equal(
	codec.getWasmStatus().simd,
	true,
	"This comparison records SIMD build hashes",
);
if (output) writeFileSync(output, gif);
process.stdout.write(
	JSON.stringify({
		initialize,
		first,
		repeats,
		wasmBytesAfterFirst,
		bytes: gif.length,
		outputSha256: createHash("sha256").update(gif).digest("hex"),
	}),
);

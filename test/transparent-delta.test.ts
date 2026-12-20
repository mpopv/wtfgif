import { GifReader } from "omggif";
import { beforeAll, describe, expect, test } from "vitest";
import { encodeRgbaGifFrames, GifWriter, initializeWasmGlobally } from "../src";

beforeAll(async () => {
	await initializeWasmGlobally();
});

const red = [255, 0, 0, 255];
const clear = [0, 0, 0, 0];
const frames = [
	Uint8Array.of(...red, ...clear),
	Uint8Array.of(...clear, ...red),
	Uint8Array.of(...clear, ...red),
	Uint8Array.of(...red, ...red),
	Uint8Array.of(...clear, ...clear),
	Uint8Array.of(...clear, ...red),
];
const delay = [3, 4, 5, 6, 7, 8];

function checkPlayback(encoded: Uint8Array) {
	const reader = new GifReader(encoded);
	expect(reader.numFrames()).toBe(frames.length);
	expect(reader.loopCount()).toBe(0);
	const canvas = new Uint8Array(8);
	// Keep the canvas between loops to check the last frame's disposal.
	for (let loop = 0; loop < 2; loop++) {
		for (const [index, frame] of frames.entries()) {
			const info = reader.frameInfo(index);
			reader.decodeAndBlitFrameRGBA(index, canvas);
			expect(info.delay).toBe(delay[index]);
			expect(canvas).toStrictEqual(frame);
			if (info.disposal === 2)
				canvas.fill(0, 4 * info.x, 4 * (info.x + info.width));
		}
	}
}

describe.each(["javascript", "wasm"] as const)(
	"%s transparent deltas",
	(backend) => {
		test.each(["quality", "fast", "exact"] as const)(
			"%s preserves every pixel",
			(quantization) => {
				const options = {
					width: 2,
					height: 1,
					frames,
					delay,
					loop: 0,
					backend,
					quantization,
					delta: true,
				};
				checkPlayback(encodeRgbaGifFrames(options));
				checkPlayback(
					encodeRgbaGifFrames({ ...options, palette: [0xff0000, 0x00ff00] }),
				);
			},
		);
	},
);

test("streaming deltas clear a moving pixel and crop the transparent border", () => {
	const output = new Uint8Array(1024);
	const writer = new GifWriter(output, 2, 1, {
		palette: [0xff0000, 0],
		loop: 0,
	});
	for (const [index, frame] of frames.entries()) {
		writer.addFrameDelta([frame[3] ? 0 : 1, frame[7] ? 0 : 1], {
			transparent: 1,
			delay: delay[index]!,
		});
	}
	const encoded = output.slice(0, writer.end());
	checkPlayback(encoded);
	expect(new GifReader(encoded).frameInfo(1).width).toBe(1);
});

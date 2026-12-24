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

function checkPlayback(encoded: Uint8Array, expected = frames) {
	const reader = new GifReader(encoded);
	expect(reader.numFrames()).toBe(expected.length);
	expect(reader.loopCount()).toBe(0);
	const canvas = new Uint8Array(expected[0]!.length);
	// Keep the canvas between loops to check the last frame's disposal.
	for (let loop = 0; loop < 2; loop++) {
		for (const [index, frame] of expected.entries()) {
			const info = reader.frameInfo(index);
			reader.decodeAndBlitFrameRGBA(index, canvas);
			expect(info.delay).toBe(delay[index]);
			expect(canvas).toStrictEqual(frame);
			if (info.disposal === 2)
				canvas.fill(0, 4 * info.x, 4 * (info.x + info.width));
		}
	}
}

test.each([17, 33, 43, 49])(
	"clears pixels across 16-byte groups and the end of a %i-pixel row",
	(width) => {
		const first = new Uint8Array(width * 4);
		for (let i = 0; i < width; i++) first.set(red, i * 4);
		const second = first.slice();
		second.set([0, 255, 0, 255], 3 * 4);
		const third = first.slice();
		third.set([0, 0, 255, 255], 0);
		third.set([0, 0, 255, 255], (width - 1) * 4);
		for (const x of [1, 15, 16, 30, 31, 32, width - 2]) {
			if (x < width - 1) third.set(clear, x * 4);
		}
		const sequence = [first, second, third];
		const gif = encodeRgbaGifFrames({
			width,
			height: 1,
			frames: sequence,
			backend: "wasm",
			delay: delay.slice(0, sequence.length),
			loop: 0,
		});
		checkPlayback(gif, sequence);
		expect(new GifReader(gif).frameInfo(1)).toMatchObject({
			x: 1,
			width: width - 2,
			disposal: 2,
		});
	},
);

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

test.each([false, true])(
	"the JavaScript encoder keeps the first clear small in a loop, growing object %s",
	(grow) => {
		const width = 128;
		const height = 128;
		const frames = [0, 1, 2].map((x) => {
			const rgba = new Uint8Array(width * height * 4);
			rgba.set(red, 4 * x);
			if (grow) rgba.set(red, 0);
			return rgba;
		});
		const output = encodeRgbaGifFrames({
			frames,
			width,
			height,
			delay: 5,
			loop: 0,
			delta: true,
			palette: [0xff0000, 0x00ff00],
			backend: "javascript",
		});
		const reader = new GifReader(output);
		expect(reader.loopCount()).toBe(0);
		const canvas = new Uint8Array(width * height * 4);
		for (let loop = 0; loop < 2; loop++) {
			for (const [i, frame] of frames.entries()) {
				const info = reader.frameInfo(i);
				expect(info.height).toBe(1);
				expect(info.width).toBeLessThanOrEqual(3);
				reader.decodeAndBlitFrameRGBA(i, canvas);
				expect(canvas.every((v, j) => v === frame[j])).toBe(true);
				if (info.disposal === 2)
					canvas.fill(0, info.x * 4, (info.x + info.width) * 4);
			}
		}
	},
);

test.each([0, 1, 128, 255])(
	"maps the unused slot %i to transparency without losing a visible color",
	(slot) => {
		const palette = Array.from({ length: 256 }, (_, i) => i * 0x010101);
		const frame = new Uint8Array(256 * 4);
		for (let i = 0; i < 256; i++) {
			if (i !== slot) frame.set([i, i, i, 255], 4 * i);
		}
		const gif = encodeRgbaGifFrames({
			width: 256,
			height: 1,
			frames: [frame],
			palette,
			quantization: "exact",
			backend: "javascript",
		});
		const reader = new GifReader(gif);
		expect(reader.frameInfo(0).transparent_index).toBe(slot);
		const canvas = new Uint8Array(frame.length);
		reader.decodeAndBlitFrameRGBA(0, canvas);
		expect(canvas).toEqual(frame);
		expect(palette).toEqual(
			Array.from({ length: 256 }, (_, i) => i * 0x010101),
		);
	},
);

test("rejects a 257th color and keeps the lowest index for duplicate colors", () => {
	const palette = Array.from({ length: 256 }, (_, i) => i * 0x010101);
	const frame = new Uint8Array(257 * 4);
	for (let i = 0; i < 256; i++) frame.set([i, i, i, 255], 4 * i);
	const encode = () =>
		encodeRgbaGifFrames({
			width: 257,
			height: 1,
			frames: [frame],
			palette,
			quantization: "quality",
			backend: "javascript",
		});
	expect(encode).toThrow(/no unused transparent slot/);
	palette[17] = palette[0]!;
	const reader = new GifReader(encode());
	expect(reader.frameInfo(0).transparent_index).toBe(17);
	const pixels = new Uint8Array(frame.length);
	reader.decodeAndBlitFrameRGBA(0, pixels);
	expect([...pixels.subarray(0, 4)]).toEqual([0, 0, 0, 255]);
	expect([...pixels.slice(-4)]).toEqual(clear);
});

import { GifReader } from "omggif";
import { describe, expect, test } from "vitest";
import { cleanupWasm, GifWriter, initializeWasmGlobally } from "../src";
import { findChangedRect } from "../src/utils/pixels";

const palette = [0, 0xff0000, 0x00ff00, 0x0000ff];

describe("indexed canvas updates", () => {
	test("writes three codes for one pixel at each palette index", () => {
		const colors = Array.from({ length: 256 }, (_, i) => i * 0x010101);
		const output = new Uint8Array(8192);
		const writer = new GifWriter(output, 2, 1, { palette: colors });
		for (let i = 0; i < colors.length; i++)
			writer.addFrame(1, 0, 1, 1, [i], { delay: i + 1 });
		const gif = output.slice(0, writer.end());
		const reader = new GifReader(gif);
		const canvas = new Uint8Array(8);
		expect(reader.numFrames()).toBe(colors.length);
		for (let i = 0; i < colors.length; i++) {
			const info = reader.frameInfo(i);
			const bits = Math.max(2, Math.ceil(Math.log2(i + 1)));
			expect(gif[info.data_offset]).toBe(bits);
			expect(gif[info.data_offset + 1]).toBe(Math.ceil((3 * (bits + 1)) / 8));
			expect(info.delay).toBe(i + 1);
			reader.decodeAndBlitFrameRGBA(i, canvas);
			expect([...canvas]).toEqual([0, 0, 0, 0, i, i, i, 255]);
		}
		for (const index of [-1, 0.5, palette.length, 2 ** 32, Number.NaN]) {
			const invalid = new GifWriter([], 1, 1, { palette });
			expect(() => invalid.addFrame(0, 0, 1, 1, [index])).toThrow(
				/index out of range/i,
			);
		}
	});

	test("uses only the pixels inside a manual image", () => {
		const encode = (pixels: number[]) => {
			const bytes: number[] = [];
			const writer = new GifWriter(bytes, 3, 1, { palette });
			writer.addFrame(2, 0, 1, 1, pixels);
			writer.end();
			return bytes;
		};
		expect(encode([1, 2, 3])).toEqual(encode([1]));
	});

	test("finds the exact bounds for short, aligned and unaligned rows", () => {
		for (const width of [1, 3, 7, 8, 15, 16, 17, 31, 32, 33, 64]) {
			const size = 4 * width;
			for (const shift of [0, 1]) {
				const a = new Uint8Array(size);
				const b = new Uint8Array(size + shift).subarray(shift);
				expect(findChangedRect(a, b, width, 4)).toBeNull();
				for (let i = 0; i < size; i++) {
					const j = (i * 31 + 9) % size;
					b[i] = 1;
					b[j] = 2;
					const first = Math.min(i % width, j % width);
					const last = Math.max(i % width, j % width);
					const top = Math.floor(Math.min(i, j) / width);
					const bottom = Math.floor(Math.max(i, j) / width);
					expect(findChangedRect(a, b, width, 4)).toEqual({
						x: first,
						y: top,
						width: last - first + 1,
						height: bottom - top + 1,
					});
					b[i] = 0;
					b[j] = 0;
				}
			}
		}
	});

	test("checks both ends of unaligned blocks and ignores extra bytes", () => {
		const width = 19;
		const height = 9;
		const count = width * height;
		const before = new Uint8Array(count + 3).subarray(1);
		const after = new Uint8Array(count + 7).subarray(3);
		after.fill(1, count);
		expect(findChangedRect(before, after, width, height)).toBeNull();
		for (let pos = 0; pos < count; pos++) {
			after[pos] = 1;
			expect(findChangedRect(before, after, width, height)).toEqual({
				x: pos % width,
				y: Math.floor(pos / width),
				width: 1,
				height: 1,
			});
			after[pos] = 0;
		}
	});

	test.each([
		[4, 452],
		[128, 252],
		[256, 224],
	])("ends a 255-byte block exactly once with %i colors", (count, center) => {
		cleanupWasm();
		const colors = Array.from({ length: count }, (_, i) => i * 0x010101);
		for (const width of [center - 1, center, center + 1]) {
			const pixels = Array.from({ length: width }, (_, i) => i % count);
			const bytes: number[] = [];
			const writer = new GifWriter(bytes, width, 1, { palette: colors });
			writer.addFrame(0, 0, width, 1, pixels);
			writer.end();
			const reader = new GifReader(Uint8Array.from(bytes));
			const info = reader.frameInfo(0);
			const data = info.data_offset;
			if (width === center) {
				expect(bytes[data + 1]).toBe(255);
				expect(bytes.slice(data + 257)).toEqual([0, 0x3b]);
			}
			const canvas = new Uint8Array(width * 4);
			reader.decodeAndBlitFrameRGBA(0, canvas);
			expect(
				canvas.every((v, i) => v === (i % 4 === 3 ? 255 : pixels[i >>> 2])),
			).toBe(true);
		}
	});

	test.each([false, true])(
		"crops a reused canvas with unaligned rows, Wasm %s",
		async (wasm) => {
			if (wasm) await initializeWasmGlobally();
			else cleanupWasm();
			const width = 79;
			const height = 15;
			const canvas = new Uint8Array(width * height + 5).subarray(3, -2);
			const output = new Uint8Array(8192);
			const writer = new GifWriter(output, width, height, { palette });
			writer.addFrameDelta(canvas, { delay: 9 });
			canvas[width * 4 + 6] = 2;
			canvas[width * 6 + 34] = 1;
			canvas[width * 9 + 43] = 3;
			writer.addFrameDelta(canvas, { delay: 9 });
			writer.addFrameDelta(canvas, { delay: 9 });
			canvas.fill(0);
			writer.addFrameDelta(canvas, { delay: 9 });
			const reader = new GifReader(output.slice(0, writer.end()));
			expect(reader.frameInfo(0)).toMatchObject({ width, height });
			for (const i of [1, 3])
				expect(reader.frameInfo(i)).toMatchObject({
					x: 6,
					y: 4,
					width: 38,
					height: 6,
				});
			expect(reader.frameInfo(2)).toMatchObject({
				width: 1,
				height: 1,
				delay: 9,
			});
			const rgba = new Uint8Array(width * height * 4);
			for (let pass = 0; pass < 2; pass++) {
				for (let i = 0; i < 4; i++) {
					reader.decodeAndBlitFrameRGBA(i, rgba);
					const offset = (6 * width + 34) * 4;
					expect(rgba[offset]).toBe(i === 1 || i === 2 ? 255 : 0);
					expect(rgba[offset + 3]).toBe(255);
				}
			}
		},
	);

	test("redraws surviving pixels after a clear and erases a disappearing object", () => {
		const bytes = new Uint8Array(1024);
		const writer = new GifWriter(bytes, 5, 1, { palette, loop: 0 });
		const frames = [
			[1, 0, 0, 0, 0],
			[1, 0, 0, 0, 2],
			[1, 0, 0, 0, 2],
			[1, 0, 0, 0, 0],
			[0, 0, 0, 0, 0],
			[0, 0, 0, 0, 0],
		];
		for (const [i, frame] of frames.entries()) {
			writer.addFrameDelta(frame, {
				delay: 3 + i,
				transparent: 0,
			});
		}
		const reader = new GifReader(bytes.slice(0, writer.end()));
		const canvas = new Uint8Array(20);
		for (let pass = 0; pass < 2; pass++) {
			for (const [i, frame] of frames.entries()) {
				const info = reader.frameInfo(i);
				expect(info).toMatchObject({ delay: 3 + i, disposal: 2 });
				reader.decodeAndBlitFrameRGBA(i, canvas);
				expect([...canvas]).toEqual(
					frame.flatMap((index) =>
						index === 0
							? [0, 0, 0, 0]
							: index === 1
								? [255, 0, 0, 255]
								: [0, 255, 0, 255],
					),
				);
				canvas.fill(0, info.x * 4, (info.x + info.width) * 4);
			}
		}
	});

	test("invalidates the previous indices after local colors, disposal or a manual update", () => {
		const output = new Uint8Array(2048);
		const w = new GifWriter(output, 4, 1, { palette });
		const frame = [1, 1, 1, 1];
		w.addFrameDelta(frame);
		w.addFrameDelta(frame, { palette: [0, 0x00ff00] });
		w.addFrameDelta(frame, { disposal: 3 });
		w.addFrameDelta(frame, { disposal: 2 });
		w.addFrameDelta(frame);
		w.addFrame(3, 0, 1, 1, [3]);
		w.addFrameDelta(frame);
		const reader = new GifReader(output.slice(0, w.end()));
		for (const i of [2, 3, 4]) expect(reader.frameInfo(i).width).toBe(4);
		expect(reader.frameInfo(5).x).toBe(3);
		expect(reader.frameInfo(6).x).toBe(3);
		const canvas = new Uint8Array(16);
		for (let i = 0; i < reader.numFrames(); i++)
			reader.decodeAndBlitFrameRGBA(i, canvas);
		expect([...canvas.slice(-4)]).toEqual([255, 0, 0, 255]);
	});

	test("finds visible pixels after a change to the transparent index", () => {
		const output = new Uint8Array(1024);
		const writer = new GifWriter(output, 5, 1, { palette });
		const frame = [0, 0, 1, 0, 0];
		writer.addFrameDelta(frame, { transparent: 0 });
		writer.addFrameDelta(frame, { transparent: 1 });
		writer.addFrameDelta(frame, {
			transparent: 0,
			disposal: 1,
		});
		writer.addFrameDelta(frame);
		const reader = new GifReader(output.slice(0, writer.end()));
		expect(reader.frameInfo(0).width).toBe(1);
		expect(reader.frameInfo(1).width).toBe(5);
		expect(reader.frameInfo(3).width).toBe(5);
	});

	test.each([false, true])(
		"clears pixels that survived a previous frame, with transparency %s",
		(transparent) => {
			const output = new Uint8Array(1024);
			const writer = new GifWriter(output, 5, 1, { palette });
			writer.addFrameDelta([1, 1, 1, 1, 1]);
			writer.addFrameDelta(transparent ? [0, 0, 2, 0, 0] : [1, 1, 1, 1, 1], {
				disposal: 2,
				...(transparent ? { transparent: 0 } : {}),
			});
			writer.addFrameDelta([0, 0, 3, 0, 0], { transparent: 0 });
			const reader = new GifReader(output.slice(0, writer.end()));
			const canvas = new Uint8Array(5 * 4);
			reader.decodeAndBlitFrameRGBA(0, canvas);
			reader.decodeAndBlitFrameRGBA(1, canvas);
			const cleared = reader.frameInfo(1);
			canvas.fill(0, cleared.x * 4, (cleared.x + cleared.width) * 4);
			reader.decodeAndBlitFrameRGBA(2, canvas);
			const expected = new Uint8Array(canvas.length);
			expected.set([0, 0, 255, 255], 8);
			expect(canvas).toEqual(expected);
		},
	);

	test.each([false, true])(
		"clears pixels from the last frame after the first delay, Wasm %s",
		async (wasm) => {
			if (wasm) await initializeWasmGlobally();
			else cleanupWasm();
			// The renderer changes its input after each call. The first frame
			// must keep its original pixels when the clear area increases.
			const width = 96;
			const output = wasm ? new Uint8Array(2048) : ([] as number[]);
			const writer = new GifWriter(output, width, 1, { palette, loop: 0 });
			const pixels = wasm
				? new Uint8Array(width)
				: new Array<number>(width).fill(0);
			pixels.fill(1, 12, 46);
			writer.addFrameDelta(pixels, { transparent: 0, delay: 2 });
			pixels.fill(0);
			writer.addFrameDelta(pixels, { transparent: 0, delay: 3 });
			const firstEnd = writer.end();
			expect(new GifReader(output.slice(0, firstEnd)).frameInfo(0).width).toBe(
				34,
			);
			writer.addFrame(95, 0, 1, 1, [2], { disposal: 1, delay: 4 });
			const end = writer.end();
			expect(writer.end()).toBe(end);
			const reader = new GifReader(output.slice(0, end));
			const first = reader.frameInfo(0);
			expect(first).toMatchObject({
				x: 12,
				width: 84,
				delay: 2,
				transparent_index: 0,
				disposal: 2,
			});
			expect(reader.frameInfo(1).delay).toBe(3);
			expect(reader.frameInfo(2).delay).toBe(4);
			const canvas = new Uint8Array(width * 4);
			for (let pass = 0; pass < 2; pass++) {
				reader.decodeAndBlitFrameRGBA(0, canvas);
				expect([...canvas.subarray(12 * 4, 13 * 4)]).toEqual([255, 0, 0, 255]);
				canvas.fill(0, first.x * 4, (first.x + first.width) * 4);
				reader.decodeAndBlitFrameRGBA(1, canvas);
				expect(canvas.every((value) => value === 0)).toBe(true);
				reader.decodeAndBlitFrameRGBA(2, canvas);
				expect([...canvas.slice(-4)]).toEqual([0, 255, 0, 255]);
			}
		},
	);

	test("accepts a larger buffer after a loop expansion exceeds the original buffer", () => {
		const output = new Uint8Array(2048);
		const writer = new GifWriter(output, 96, 1, { palette, loop: 0 });
		const frame = new Uint8Array(96);
		frame[0] = 1;
		writer.addFrameDelta(frame, { transparent: 0, delay: 1 });
		writer.addFrame(95, 0, 1, 1, [2], { delay: 4 });
		const short = output.subarray(0, writer.getOutputBufferPosition() + 1);
		writer.setOutputBuffer(short);
		expect(() => writer.end()).toThrow(/too small/);
		writer.setOutputBuffer(output);
		const reader = new GifReader(output.slice(0, writer.end()));
		expect(reader.frameInfo(0).width).toBe(96);
		expect(reader.frameInfo(1).delay).toBe(4);
	});

	test.each([false, true])(
		"keeps the initial clear small after a full replacement, transparency %s",
		(useTransparent) => {
			const output = new Uint8Array(2048);
			const writer = new GifWriter(output, 32, 1, { palette, loop: 0 });
			const first = new Uint8Array(32);
			first[7] = 1;
			writer.addFrameDelta(first, { transparent: 0, delay: 2 });
			writer.addFrameDelta(new Uint8Array(32).fill(2), {
				delay: 3,
				disposal: 1,
				...(useTransparent ? { transparent: 3 } : {}),
			});
			writer.addFrameDelta(new Uint8Array(32).fill(3), { delay: 4 });
			const reader = new GifReader(output.slice(0, writer.end()));
			expect(reader.frameInfo(0)).toMatchObject({
				x: 7,
				width: 1,
				delay: 2,
				disposal: 2,
			});
			expect(reader.frameInfo(1)).toMatchObject({ width: 32, delay: 3 });
		},
	);

	test.each(["restored", "hole"])(
		"preserves the first clear when the second frame has a %s pixel",
		(mode) => {
			const output = new Uint8Array(2048);
			const writer = new GifWriter(output, 32, 1, { palette, loop: 0 });
			const first = new Uint8Array(32);
			first[7] = 1;
			writer.addFrameDelta(first, { transparent: 0, delay: 2 });
			const second = new Uint8Array(32).fill(2);
			if (mode === "hole") second[31] = 3;
			writer.addFrameDelta(second, {
				delay: 3,
				transparent: 3,
				disposal: mode === "restored" ? 3 : 1,
			});
			writer.addFrameDelta(new Uint8Array(32), {
				transparent: 0,
				delay: 4,
				disposal: 1,
			});
			writer.addFrame(31, 0, 1, 1, [2], { delay: 5 });
			const reader = new GifReader(output.slice(0, writer.end()));
			const clear = reader.frameInfo(0);
			expect(clear.x + clear.width).toBe(32);
			const canvas = new Uint8Array(32 * 4);
			for (let pass = 0; pass < 2; pass++) {
				reader.decodeAndBlitFrameRGBA(0, canvas);
				canvas.fill(0, clear.x * 4, (clear.x + clear.width) * 4);
				const saved = canvas.slice();
				reader.decodeAndBlitFrameRGBA(1, canvas);
				if (mode === "restored") canvas.set(saved);
				reader.decodeAndBlitFrameRGBA(2, canvas);
				expect(canvas[127]).toBe(0);
				reader.decodeAndBlitFrameRGBA(3, canvas);
				expect(canvas[127]).toBe(255);
			}
		},
	);

	test.each([4, 128, 256])(
		"keeps the initial indices across long clear runs for a palette of %i",
		(count) => {
			const width = 513,
				height = 211,
				index = count - 1;
			const frame = new Uint8Array(width * height).fill(index);
			const colors = Array.from({ length: count }, (_, i) => i * 0x010101);
			const output = new Uint8Array(width * height * 2 + 4096);
			const writer = new GifWriter(output, width, height, {
				palette: colors,
				loop: 2,
			});
			for (let y = 98; y < 112; y++)
				for (let x = 56; x < 389; x++) frame[y * width + x] = (x + y) % index;
			const expected = frame.slice();
			writer.addFrameDelta(frame, { delay: 3, transparent: index });
			frame.fill(index);
			writer.addFrameDelta(frame, { delay: 4, transparent: index });
			writer.addFrame(0, 0, 1, 1, [2]);
			const interim = writer.end();
			expect(
				new GifReader(output.slice(0, interim)).frameInfo(0),
			).toMatchObject({ x: 0, y: 0, width: 389, height: 112 });
			writer.addFrame(width - 1, height - 1, 1, 1, [1]);
			const reader = new GifReader(output.slice(0, writer.end()));
			expect(reader.numFrames()).toBe(4);
			expect(reader.frameInfo(0)).toMatchObject({ x: 0, y: 0, width, height });
			const pixels = new Uint8Array(frame.length * 4);
			reader.decodeAndBlitFrameRGBA(0, pixels);
			const decoded = new Uint8Array(frame.length);
			for (let i = 0; i < decoded.length; i++)
				decoded[i] = pixels[i * 4 + 3] ? pixels[i * 4]! : index;
			expect(decoded).toEqual(expected);
			expect(reader.frameInfo(3).x).toBe(width - 1);
		},
	);

	test("clears the previous loop after a restore on the first frame", () => {
		const output = new Uint8Array(1024);
		const writer = new GifWriter(output, 3, 1, { palette, loop: 0 });
		writer.addFrameDelta([1, 1, 1], { disposal: 3 });
		writer.addFrameDelta([0, 2, 0], { transparent: 0, disposal: 2 });
		writer.addFrameDelta([3, 0, 0], { transparent: 0, disposal: 3 });
		writer.addFrameDelta([0, 0, 1], { transparent: 0, disposal: 1 });
		const reader = new GifReader(output.slice(0, writer.end()));
		const canvas = new Uint8Array(12);
		for (let pass = 0; pass < 2; pass++) {
			const saved = canvas.slice();
			reader.decodeAndBlitFrameRGBA(0, canvas);
			canvas.set(saved);
			reader.decodeAndBlitFrameRGBA(1, canvas);
			const cleared = reader.frameInfo(1);
			canvas.fill(0, cleared.x * 4, (cleared.x + cleared.width) * 4);
			reader.decodeAndBlitFrameRGBA(2, canvas);
			expect([...canvas]).toEqual([0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0]);
			canvas.fill(0);
			reader.decodeAndBlitFrameRGBA(3, canvas);
		}
	});

	test("rejects short input and frames outside the canvas before a write", () => {
		const writer = new GifWriter([], 4, 2, { palette });
		const start = writer.getOutputBufferPosition();
		expect(() => writer.addFrameDelta([0])).toThrow(/Not enough pixels/);
		expect(() => writer.addFrame(3, 0, 2, 1, [1, 2])).toThrow(RangeError);
		expect(writer.getOutputBufferPosition()).toBe(start);
	});

	test("uses the canvas from before a temporary overlay", () => {
		const output = new Uint8Array(1024);
		const writer = new GifWriter(output, 5, 1, { palette });
		writer.addFrameDelta([1, 1, 1, 1, 1]);
		writer.addFrameDelta([1, 1, 2, 1, 1], { disposal: 3 });
		writer.addFrameDelta([1, 1, 2, 1, 1]);
		const reader = new GifReader(output.slice(0, writer.end()));
		const canvas = new Uint8Array(20);
		reader.decodeAndBlitFrameRGBA(0, canvas);
		const saved = canvas.slice();
		reader.decodeAndBlitFrameRGBA(1, canvas);
		reader.decodeAndBlitFrameRGBA(2, saved);
		expect(saved).toEqual(canvas);
		expect(reader.frameInfo(2)).toMatchObject({ x: 2, width: 1 });
	});

	test("keeps all 256 indices distinct from an unknown pixel", () => {
		const colors = Array.from({ length: 256 }, (_, i) => 0x010101 * i);
		const output = new Uint8Array(4096);
		const writer = new GifWriter(output, 5, 1, { palette: colors });
		writer.addFrame(1, 0, 3, 1, [255, 0, 255]);
		const pixels = Uint8Array.of(0, 255, 0, 255, 255);
		writer.addFrameDelta(pixels);
		writer.addFrame(2, 0, 1, 1, [0], { palette: [0xff0000, 0] });
		writer.addFrameDelta(pixels);
		writer.addFrame(3, 0, 1, 1, [255], { disposal: 2 });
		writer.addFrameDelta(pixels);
		const reader = new GifReader(output.slice(0, writer.end()));
		expect(reader.frameInfo(1)).toMatchObject({ x: 0, width: 5 });
		expect(reader.frameInfo(3)).toMatchObject({ x: 2, width: 1 });
		expect(reader.frameInfo(5)).toMatchObject({ x: 3, width: 1 });
		const canvas = new Uint8Array(20);
		for (let i = 0; i < reader.numFrames(); i++) {
			reader.decodeAndBlitFrameRGBA(i, canvas);
			if (i === 4) canvas.fill(0, 12, 16);
		}
		expect([...canvas]).toEqual([...pixels].flatMap((i) => [i, i, i, 255]));
	});

	test.each([4, 256])(
		"clears an empty image across LZW resets with %i colors",
		(count) => {
			const colors = Array.from({ length: count }, (_, i) => 0x010101 * i);
			const transparent = count - 1;
			const codes = count === 4 ? 126 : 254;
			const interval = (codes * (codes + 1)) / 2;
			for (const width of [
				16,
				interval - 1,
				interval,
				interval + 1,
				2 * interval + 1,
			]) {
				const output = new Uint8Array(2 * width + 4096);
				const writer = new GifWriter(output, width, 1, { palette: colors });
				const frame = new Uint8Array(width);
				writer.addFrameDelta(frame);
				frame.fill(transparent);
				const start = writer.getOutputBufferPosition();
				writer.addFrameDelta(frame, { transparent });
				if (width > 16)
					expect(writer.getOutputBufferPosition() - start).toBeLessThan(1024);
				frame[width - 1] = 1;
				writer.addFrameDelta(frame, { transparent });
				const reader = new GifReader(output.slice(0, writer.end()));
				expect(reader.frameInfo(1)).toMatchObject({ width, disposal: 2 });
				const canvas = new Uint8Array(4 * width);
				reader.decodeAndBlitFrameRGBA(0, canvas);
				const before = canvas.slice();
				reader.decodeAndBlitFrameRGBA(1, canvas);
				expect(canvas.every((value, i) => value === before[i])).toBe(true);
				canvas.fill(0);
				reader.decodeAndBlitFrameRGBA(2, canvas);
				expect([...canvas.slice(-4)]).toEqual([1, 1, 1, 255]);
				expect(canvas.subarray(0, -4).some(Boolean)).toBe(false);
			}
		},
	);

	test("finds both edges in the same group of four pixels", () => {
		const before = new Uint8Array(64 * 5);
		const after = before.slice();
		after[64 + 23] = 1;
		after[2 * 64 + 21] = 2;
		after[3 * 64 + 22] = 3;
		expect(findChangedRect(before, after, 64, 5)).toEqual({
			x: 21,
			y: 1,
			width: 3,
			height: 3,
		});
	});

	test("writes a short four-color rectangle with the minimum code size", () => {
		const output = new Uint8Array(1024);
		const writer = new GifWriter(output, 32, 16, { palette });
		const input = Uint8Array.from({ length: 512 }, (_, i) => i % 4);
		writer.addFrameDelta(input);
		const gif = output.slice(0, writer.end());
		const reader = new GifReader(gif);
		expect(gif[reader.frameInfo(0).data_offset]).toBe(2);
		const pixels = new Uint8Array(512 * 4);
		reader.decodeAndBlitFrameRGBA(0, pixels);
		expect([...pixels.slice(-4)]).toEqual([0, 0, 255, 255]);
	});

	test.each([false, true])(
		"keeps isolated changes inside long runs, Wasm %s",
		async (wasm) => {
			if (wasm) await initializeWasmGlobally();
			else cleanupWasm();
			const colors = Array.from({ length: 256 }, (_, i) => i * 0x010101);
			for (const width of [64, 8191, 8192, 8193]) {
				const data = new Uint8Array(width + 5).subarray(3, -2).fill(255);
				const output = new Uint8Array(4 * width + 2048);
				const writer = new GifWriter(output, width, 1, { palette: colors });
				writer.addFrameDelta(data);
				const changed = width - 7;
				data[changed] = 3;
				writer.addFrame(0, 0, width, 1, data);
				const reader = new GifReader(output.slice(0, writer.end()));
				const canvas = new Uint8Array(width * 4);
				reader.decodeAndBlitFrameRGBA(0, canvas);
				expect(canvas.every((v) => v === 255)).toBe(true);
				reader.decodeAndBlitFrameRGBA(1, canvas);
				expect(
					canvas.every((v, i) => v === (i % 4 === 3 ? 255 : data[i >>> 2])),
				).toBe(true);
			}
			const invalid = new Uint8Array(512).fill(1);
			invalid[27] = 128;
			const writer = new GifWriter([], 512, 1, {
				palette: colors.slice(0, 128),
			});
			expect(() => writer.addFrameDelta(invalid)).toThrow(
				/index out of range/i,
			);
		},
	);

	test("keeps every pixel when only the sampled areas have long runs", async () => {
		await initializeWasmGlobally();
		const colors = Array.from({ length: 256 }, (_, i) => i * 0x010101);
		for (const width of [8191, 8192, 8193]) {
			const pixels = Uint8Array.from({ length: width }, (_, i) => i * 131);
			// Short and long images use different samples. Leave the rest of
			// the image textured to check both decisions at the size limit.
			const strips = width < 8192 ? 4 : 13;
			const length = width < 8192 ? 4 : 48;
			for (let i = 1; i < strips; i++) {
				const start = i * Math.floor(width / strips);
				pixels.fill(i, start, start + length);
			}
			const output = new Uint8Array(width * 2);
			const writer = new GifWriter(output, width, 1, { palette: colors });
			writer.addFrame(0, 0, width, 1, pixels);
			const reader = new GifReader(output.slice(0, writer.end()));
			const codes = width + Math.ceil(width / 254) + 1;
			const bytes = Math.ceil((codes * 9) / 8);
			expect(reader.frameInfo(0).data_length).toBeLessThanOrEqual(
				2 + bytes + Math.ceil(bytes / 255),
			);
			const canvas = new Uint8Array(width * 4);
			reader.decodeAndBlitFrameRGBA(0, canvas);
			expect(
				canvas.every((v, i) => v === (i % 4 === 3 ? 255 : pixels[i >>> 2])),
			).toBe(true);
		}
	});

	test("includes all changes between the first and last changed rows", () => {
		const oldFrame = new Uint32Array(7 * 5);
		const next = oldFrame.slice();
		next[1 * 7 + 4] = 1;
		next[2 * 7 + 1] = 2;
		next[2 * 7 + 6] = 3;
		next[3 * 7 + 3] = 4;
		expect(findChangedRect(oldFrame, next, 7, 5)).toEqual({
			x: 1,
			y: 1,
			width: 6,
			height: 3,
		});
	});
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GifReader as OmgGifReader } from "omggif";
import { describe, expect, test } from "vitest";
import {
	encodeIndexedGifFrames,
	encodeRgbaGifFrames,
	GifReader,
	GifWriter,
	getWasmStatus,
} from "../src/index";

const maybeTest = getWasmStatus().initialized ? test : test.skip;

function sentinelCanvas(width: number, height: number): Uint8Array {
	const canvas = new Uint8Array(width * height * 4);
	for (let offset = 0; offset < canvas.length; offset += 4) {
		canvas[offset] = 0x11;
		canvas[offset + 1] = 0x22;
		canvas[offset + 2] = 0x33;
		canvas[offset + 3] = 0x44;
	}
	return canvas;
}

function makeDisposalGif(): Uint8Array {
	const palette = [0x000000, 0xff0000, 0x00ff00, 0x0000ff];
	const buf = new Uint8Array(128);
	const writer = new GifWriter(buf, 2, 2, { palette });
	writer.addFrame(0, 0, 2, 2, new Uint8Array([1, 1, 1, 1]), {
		disposal: 1,
	});
	writer.addFrame(0, 0, 1, 2, new Uint8Array([2, 2]), {
		disposal: 3,
	});
	writer.addFrame(1, 0, 1, 2, new Uint8Array([3, 3]));
	return buf.slice(0, writer.end());
}

function makeDuplicateFrameGif(): Uint8Array {
	const palette = [0x000000, 0xff0000];
	const buf = new Uint8Array(100);
	const writer = new GifWriter(buf, 2, 2, { palette });
	writer.addFrame(0, 0, 2, 2, new Uint8Array([1, 1, 1, 1]));
	writer.addFrame(0, 0, 2, 2, new Uint8Array([1, 1, 1, 1]));
	return buf.slice(0, writer.end());
}

function makeQualityGradient(width: number, height: number): Uint8Array {
	const rgba = new Uint8Array(width * height * 4);
	let offset = 0;
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			rgba[offset++] = (x * 13 + y * 7) & 255;
			rgba[offset++] = (x * 5 + y * 17) & 255;
			rgba[offset++] = (x * 19 + y * 3) & 255;
			rgba[offset++] = 255;
		}
	}
	return rgba;
}

describe("Rust/Wasm core decode backend", () => {
	maybeTest("prepares indexed frames that copy like omggif RGBA", () => {
		const gif = readFileSync(join(__dirname, "gifs", "party_blob.gif"));
		const omg = new OmgGifReader(gif);
		const wtf = new GifReader(gif);
		const prepared = wtf.prepareFrames({
			backend: "wasm",
			cache: "indices",
			frameIndices: [0, 1, 2],
		});

		expect(prepared.frames.length).toBe(3);
		expect(prepared.frames[0]?.indices).toBeInstanceOf(Uint8Array);
		expect(prepared.frames[0]?.palette).toBeInstanceOf(Uint32Array);

		for (const frameIndex of [0, 1, 2]) {
			const expected = sentinelCanvas(omg.width, omg.height);
			const actual = sentinelCanvas(omg.width, omg.height);
			omg.decodeAndBlitFrameRGBA(frameIndex, expected);
			prepared.copyFrame(frameIndex, actual);
			expect(actual).toStrictEqual(expected);
		}

		prepared.dispose();
		wtf.dispose();
	});

	maybeTest("prepares composited playback frames like the JS backend", () => {
		const gif = makeDisposalGif();
		const jsReader = new GifReader(gif);
		const nativeReader = new GifReader(gif);
		const expectedPrepared = jsReader.preparePlayback({
			backend: "javascript",
			deltas: true,
		});
		const actualPrepared = nativeReader.preparePlayback({
			backend: "wasm",
			deltas: true,
		});

		expect(actualPrepared.composited).toBe(true);
		expect(actualPrepared.frames.length).toBe(expectedPrepared.frames.length);
		expect(actualPrepared.getFramePixels(0)).toBeInstanceOf(Uint32Array);
		expect(actualPrepared.getFrameBytes(0)?.byteLength).toBe(16);

		for (let frameIndex = 0; frameIndex < 3; frameIndex++) {
			const expectedFrame = expectedPrepared.getFrame(frameIndex);
			const actualFrame = actualPrepared.getFrame(frameIndex);
			expect(actualFrame?.changedX).toBe(expectedFrame?.changedX);
			expect(actualFrame?.changedY).toBe(expectedFrame?.changedY);
			expect(actualFrame?.changedWidth).toBe(expectedFrame?.changedWidth);
			expect(actualFrame?.changedHeight).toBe(expectedFrame?.changedHeight);
			expect(actualFrame?.changedPixels).toStrictEqual(
				expectedFrame?.changedPixels,
			);
		}

		for (let frameIndex = 0; frameIndex < 3; frameIndex++) {
			const expected = new Uint8Array(16);
			const actual = new Uint8Array(16);
			expectedPrepared.copyFrame(frameIndex, expected);
			actualPrepared.copyFrame(frameIndex, actual);
			expect(actual).toStrictEqual(expected);
		}

		const expectedPlayer = expectedPrepared.createPlayer(new Uint8Array(16));
		const actualPlayer = actualPrepared.createPlayer(new Uint8Array(16));
		for (let frameIndex = 0; frameIndex < 3; frameIndex++) {
			expectedPlayer.next();
			actualPlayer.next();
			expect(actualPlayer.target).toStrictEqual(expectedPlayer.target);
			expect(actualPlayer.currentIndex).toBe(frameIndex);
		}

		expectedPrepared.dispose();
		actualPrepared.dispose();
		jsReader.dispose();
		nativeReader.dispose();
	});

	maybeTest("deduplicates identical Wasm composited frames", () => {
		const reader = new GifReader(makeDuplicateFrameGif());
		const prepared = reader.preparePlayback({ backend: "wasm" });

		expect(prepared.frames[0]?.pixels).toBe(prepared.frames[1]?.pixels);
		expect(prepared.byteLength).toBe(16);

		prepared.dispose();
		reader.dispose();
	});

	maybeTest("respects maxBytes", () => {
		const gif = readFileSync(join(__dirname, "gifs", "party_blob.gif"));
		const reader = new GifReader(gif);

		expect(() =>
			reader.prepareFrames({
				backend: "wasm",
				cache: "indices",
				frameIndices: [0],
				maxBytes: 1,
			}),
		).toThrow(/maxBytes/);

		reader.dispose();
	});

	maybeTest("respects maxBytes for composited frames", () => {
		const reader = new GifReader(makeDisposalGif());

		expect(() =>
			reader.preparePlayback({
				backend: "wasm",
				maxBytes: 1,
			}),
		).toThrow(/maxBytes/);

		reader.dispose();
	});

	maybeTest("encodes indexed delta GIFs through the Wasm wrapper", () => {
		const width = 4;
		const height = 4;
		const palette = [0x000000, 0xff0000, 0x00ff00];
		const frame0 = new Uint8Array(width * height).fill(1);
		const frame1 = frame0.slice();
		frame1[1] = 2;
		frame1[5] = 2;
		const frames = new Uint8Array(width * height * 2);
		frames.set(frame0, 0);
		frames.set(frame1, width * height);

		const encoded = encodeIndexedGifFrames({
			width,
			height,
			palette,
			frames,
			delay: 3,
			backend: "wasm",
			delta: true,
		});
		const reader = new GifReader(encoded);

		expect(reader.numFrames()).toBe(2);
		expect(reader.frameInfo(1).x).toBe(1);
		expect(reader.frameInfo(1).y).toBe(0);
		expect(reader.frameInfo(1).width).toBe(1);
		expect(reader.frameInfo(1).height).toBe(2);
	});

	maybeTest("encodes per-frame delays through the Wasm wrapper", () => {
		const encoded = encodeIndexedGifFrames({
			width: 1,
			height: 1,
			palette: [0x000000, 0xffffff],
			frames: new Uint8Array([0, 1, 0]),
			delay: new Uint16Array([2, 5, 13]),
			backend: "wasm",
		});
		const reader = new GifReader(encoded);

		expect(reader.numFrames()).toBe(3);
		expect(reader.frameInfo(0).delay).toBe(2);
		expect(reader.frameInfo(1).delay).toBe(5);
		expect(reader.frameInfo(2).delay).toBe(13);
	});

	maybeTest("keeps Wasm pixel index validation in Rust", () => {
		expect(() =>
			encodeIndexedGifFrames({
				width: 1,
				height: 1,
				palette: [0x000000, 0xffffff],
				frames: new Uint8Array([0, 2]),
				frameCount: 2,
				backend: "wasm",
				delta: true,
			}),
		).toThrow(/Pixel index out of range/);
	});

	maybeTest("encodes RGBA GIFs through the Wasm wrapper", () => {
		const width = 2;
		const height = 2;
		const frames = new Uint8Array([
			255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 255, 0,
			255, 0, 0, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255,
		]);

		const encoded = encodeRgbaGifFrames({
			width,
			height,
			frames,
			delay: 5,
			backend: "wasm",
		});
		const repeated = encodeRgbaGifFrames({
			width,
			height,
			frames,
			delay: 5,
			backend: "wasm",
		});
		const reader = new GifReader(encoded);
		const first = new Uint8Array(width * height * 4);
		const second = new Uint8Array(width * height * 4);

		expect(repeated).toStrictEqual(encoded);
		expect(reader.numFrames()).toBe(2);
		expect(reader.frameInfo(0).delay).toBe(5);
		reader.decodeAndBlitFrameRGBA(0, first);
		reader.decodeAndBlitFrameRGBA(1, second);
		expect(first).toStrictEqual(frames.subarray(0, 16));
		expect(second).toStrictEqual(frames.subarray(16));
	});

	maybeTest(
		"reuses quality histograms across normal and large RGBA encodes",
		() => {
			const smallFrame = makeQualityGradient(128, 128);
			const smallFrames = new Uint8Array(smallFrame.length * 2);
			smallFrames.set(smallFrame);
			smallFrames.set(smallFrame, smallFrame.length);
			const small = encodeRgbaGifFrames({
				width: 128,
				height: 128,
				frameCount: 2,
				frames: smallFrames,
				backend: "wasm",
				quantization: "quality",
			});
			const large = encodeRgbaGifFrames({
				width: 1024,
				height: 1024,
				frames: makeQualityGradient(1024, 1024),
				backend: "wasm",
				quantization: "quality",
			});
			const repeated = encodeRgbaGifFrames({
				width: 128,
				height: 128,
				frames: makeQualityGradient(128, 128),
				backend: "wasm",
				quantization: "quality",
			});

			expect(new GifReader(small).numFrames()).toBe(2);
			expect(new GifReader(large).numFrames()).toBe(1);
			expect(new GifReader(repeated).numFrames()).toBe(1);
		},
	);

	maybeTest("adds both colors of each pixel pair to the histogram", () => {
		// Each of two bins contains all 512 combinations of offsets 0 to 7.
		// The mean offset in each channel is 3.5 and rounds up to 4.
		const block = new Uint8Array(4096 * 4);
		const expected = new Uint8Array(block.length);
		for (let i = 0; i < 4096; i++) {
			// Some pairs share a bin. Others use different bins.
			const second = i % 8 >= 3 && i % 8 < 7;
			const r = second ? 192 : 32;
			const g = second ? 240 : 96;
			const b = second ? 32 : 192;
			block.set(
				[r + ((i >> 3) & 7), g + ((i >> 6) & 7), b + ((i >> 9) & 7), 255],
				i * 4,
			);
			expected.set([r + 4, g + 4, b + 4, 255], i * 4);
		}
		for (const [width, height] of [
			[64, 64],
			[1000, 1024],
		] as const) {
			const frames = new Uint8Array(width * height * 4);
			for (let at = 0; at < frames.length; at += block.length) {
				frames.set(block, at);
			}
			const gif = encodeRgbaGifFrames({
				width,
				height,
				frames,
				backend: "wasm",
				quantization: "quality",
			});
			const pixels = new Uint8Array(frames.length);
			new OmgGifReader(gif).decodeAndBlitFrameRGBA(0, pixels);
			expect(pixels.every((v, i) => v === expected[i % block.length])).toBe(
				true,
			);
		}
	});

	maybeTest("encodes pixel-perfect fast-mode indexed and RGBA GIFs", () => {
		const indexedFrames = new Uint8Array([0, 1, 2, 3, 3, 2, 1, 0]);
		const palette = [0x000000, 0xffffff, 0xff0000, 0x00ff00];
		const indexedGif = encodeIndexedGifFrames({
			width: 2,
			height: 2,
			frames: indexedFrames,
			palette,
			delay: [3, 7],
			backend: "wasm",
		});
		const rgbaFrames = new Uint8Array([
			0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 255,
			0, 255, 255, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255,
		]);
		const rgbaGif = encodeRgbaGifFrames({
			width: 2,
			height: 2,
			frames: rgbaFrames,
			palette,
			delay: [3, 7],
			backend: "wasm",
		});

		for (const encoded of [indexedGif, rgbaGif]) {
			const reader = new GifReader(encoded);
			expect(reader.numFrames()).toBe(2);
			for (let frame = 0; frame < 2; frame++) {
				const decoded = new Uint8Array(16);
				reader.decodeAndBlitFrameRGBA(frame, decoded);
				expect(decoded).toStrictEqual(
					rgbaFrames.subarray(frame * 16, (frame + 1) * 16),
				);
				expect(reader.frameInfo(frame).delay).toBe(frame === 0 ? 3 : 7);
			}
		}
	});

	maybeTest(
		"quantizes arbitrary RGBA with independent quantization and palette modes",
		() => {
			const width = 16;
			const height = 16;
			const frameBytes = width * height * 4;
			const frames = new Uint8Array(frameBytes * 2);
			for (let value = 0; value < 256; value++) {
				const first = value * 4;
				frames[first] = value;
				frames[first + 1] = (value * 3) & 0xff;
				frames[first + 3] = 255;
				const second = frameBytes + value * 4;
				frames[second + 1] = value;
				frames[second + 2] = (value * 5 + 1) & 0xff;
				frames[second + 3] = 255;
			}

			const fastGlobal = encodeRgbaGifFrames({
				width,
				height,
				frames,
				quantization: "fast",
				backend: "wasm",
			});
			const qualityGlobal = encodeRgbaGifFrames({
				width,
				height,
				frames,
				quantization: "quality",
				backend: "wasm",
			});
			const exactLocal = encodeRgbaGifFrames({
				width,
				height,
				frames,
				quantization: "exact",
				paletteMode: "local",
				backend: "wasm",
			});

			expect(new GifReader(fastGlobal).numFrames()).toBe(2);
			expect(new GifReader(qualityGlobal).numFrames()).toBe(2);
			const localReader = new GifReader(exactLocal);
			expect(localReader.numFrames()).toBe(2);
			for (let frame = 0; frame < 2; frame++) {
				const decoded = new Uint8Array(frameBytes);
				localReader.decodeAndBlitFrameRGBA(frame, decoded);
				expect(decoded).toStrictEqual(
					frames.subarray(frame * frameBytes, (frame + 1) * frameBytes),
				);
				expect(localReader.frameInfo(frame).disposal).toBe(3);
			}
		},
	);

	maybeTest(
		"fast RGBA mode rejects colors and alpha GIF cannot preserve",
		() => {
			expect(() =>
				encodeRgbaGifFrames({
					width: 1,
					height: 1,
					frames: new Uint8Array([1, 2, 3, 128]),
					quantization: "exact",
					backend: "wasm",
				}),
			).toThrow(/alpha values of exactly 0 or 255/);
			expect(() =>
				encodeRgbaGifFrames({
					width: 1,
					height: 1,
					palette: [0x000000, 0xffffff],
					frames: new Uint8Array([1, 2, 3, 255]),
					quantization: "exact",
					backend: "wasm",
				}),
			).toThrow(/outside the supplied palette/);
		},
	);

	maybeTest("encodes RGBA transparency through the Wasm wrapper", () => {
		const encoded = encodeRgbaGifFrames({
			width: 2,
			height: 1,
			frames: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 0]),
			backend: "wasm",
		});
		const reader = new GifReader(encoded);
		const prepared = reader.preparePlayback();

		expect(reader.frameInfo(0).transparent_index).not.toBeNull();
		expect(Array.from(prepared.getFrameBytes(0)!)).toStrictEqual([
			255, 0, 0, 255, 0, 0, 0, 0,
		]);
		prepared.dispose();
	});

	maybeTest(
		"encodes custom RGBA alpha thresholds through the Wasm wrapper",
		() => {
			const encoded = encodeRgbaGifFrames({
				width: 2,
				height: 1,
				palette: [0xff0000, 0x0000ff],
				frames: new Uint8Array([255, 0, 0, 64, 0, 0, 255, 255]),
				alphaThreshold: 32,
				backend: "wasm",
			});
			const reader = new GifReader(encoded);
			const prepared = reader.preparePlayback();

			expect(reader.frameInfo(0).transparent_index).toBeNull();
			expect(Array.from(prepared.getFrameBytes(0)!)).toStrictEqual([
				255, 0, 0, 255, 0, 0, 255, 255,
			]);
			prepared.dispose();
		},
	);

	maybeTest("encodes RGBA delta GIFs through the Wasm wrapper", () => {
		const width = 3;
		const height = 2;
		const frame0 = new Uint8Array([
			255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0,
			255, 255, 0, 0, 255,
		]);
		const frame1 = frame0.slice();
		frame1.set([0, 255, 0, 255], 8);
		const frames = new Uint8Array(frame0.length + frame1.length);
		frames.set(frame0, 0);
		frames.set(frame1, frame0.length);

		const encoded = encodeRgbaGifFrames({
			width,
			height,
			frames,
			palette: [0xff0000, 0x00ff00],
			backend: "wasm",
			delta: true,
		});
		const reader = new GifReader(encoded);
		const decoded = new Uint8Array(width * height * 4);

		expect(reader.frameInfo(1).x).toBe(2);
		expect(reader.frameInfo(1).y).toBe(0);
		expect(reader.frameInfo(1).width).toBe(1);
		expect(reader.frameInfo(1).height).toBe(1);
		reader.decodeAndBlitFrameRGBA(0, decoded);
		reader.decodeAndBlitFrameRGBA(1, decoded);
		expect(decoded).toStrictEqual(frame1);
	});
});

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
	cleanupWasm,
	encodeRgbaGifFrames,
	getWasmCoreModule,
	initializeWasmGlobally,
	setWasmCoreModule,
} from "../src/encode";
import {
	encodeRgbaGifFrames as encodeRgbaGifFramesGeneral,
	GifReader,
	initializeWasmGlobally as initializeGeneralWasm,
} from "../src/index";

const frames = Uint8Array.of(
	255,
	0,
	0,
	255,
	0,
	0,
	255,
	255,
	0,
	255,
	0,
	255,
	255,
	255,
	0,
	255,
);

const frameInputCases = [
	["Uint8Array frames", () => [frames.subarray(0, 8), frames.subarray(8)]],
	[
		"Uint8ClampedArray frames",
		() => [
			new Uint8ClampedArray(frames.subarray(0, 8)),
			new Uint8ClampedArray(frames.subarray(8)),
		],
	],
	[
		"frames with trailing bytes",
		() => [
			Uint8Array.of(...frames.subarray(0, 8), 1, 2, 3, 4),
			Uint8Array.of(...frames.subarray(8), 5, 6, 7, 8),
		],
	],
] as const;

beforeAll(async () => {
	await Promise.all([initializeWasmGlobally(), initializeGeneralWasm()]);
});

afterAll(() => {
	cleanupWasm();
});

describe("encode-only quality entry", () => {
	test("prepares code and exported shims before the first real encode", () => {
		const module = getWasmCoreModule();
		if (!module) throw new Error("Expected initialized encode module.");
		const prepare = vi.fn(module.prepare_quality_encoder_code);
		const encode =
			module.encode_rgba_quality_low_res_constant_delay_scratch_from_input;
		let stableColors = 0;
		let fullPalette = false;
		let repeatedOverlay = false;
		const prepareEncode = vi.fn((...args: Parameters<typeof encode>) => {
			const [bytes, width, height, count] = args;
			if (width === 128 && height === 128 && (count === 8 || count === 12)) {
				const start = reserve.mock.results[0]!.value;
				const pixels = new Uint32Array(
					module.wasm_memory().buffer,
					start,
					bytes / 4,
				);
				const colors = new Set(pixels).size;
				if (count === 12 && !args[8] && !repeatedOverlay) {
					const area = width * height;
					const first = pixels.subarray(0, area);
					repeatedOverlay =
						first.includes(0) &&
						first.some((p, i) => p !== pixels[area + i]) &&
						first.every((p, i) => p === pixels[2 * area + i]);
				}
				if (count === 12 && args[8]) stableColors = colors;
				if (count === 8 && colors === 256) {
					fullPalette = true;
					expect(args[8]).toBe(true);
					expect(pixels[3]).toBe(pixels[0]);
					expect(pixels[4]).not.toBe(pixels[0]);
				}
			}
			return encode(...args);
		});
		const prepareLargeEncode = vi.fn(
			module.encode_rgba_quality_gif_constant_delay_scratch_from_input,
		);
		const prepareOutputPointer = vi.fn(module.gif_output_scratch_ptr);
		const reserve = vi.fn(module.indexed_lzw_input_scratch_reserve);
		setWasmCoreModule({
			...module,
			prepare_quality_encoder_code: prepare,
			encode_rgba_quality_low_res_constant_delay_scratch_from_input:
				prepareEncode,
			encode_rgba_quality_gif_constant_delay_scratch_from_input:
				prepareLargeEncode,
			gif_output_scratch_ptr: prepareOutputPointer,
			indexed_lzw_input_scratch_reserve: reserve,
		});

		try {
			expect(prepare).toHaveBeenCalledTimes(1);
			expect(prepareEncode).toHaveBeenNthCalledWith(
				1,
				0,
				1,
				1,
				0,
				0,
				0,
				128,
				false,
				false,
				false,
			);
			expect(prepareEncode).toHaveBeenNthCalledWith(
				2,
				128 * 128 * 8 * 4,
				128,
				128,
				8,
				0,
				0,
				128,
				false,
				false,
				true,
			);
			const frameArrayPasses = 16;
			const lowResCalls = 23 + frameArrayPasses;
			expect(prepareEncode).toHaveBeenCalledTimes(lowResCalls);
			expect(prepareEncode).toHaveBeenCalledWith(
				128 * 128 * 8 * 4,
				128,
				128,
				8,
				0,
				0,
				128,
				false,
				true,
				false,
			);
			expect(fullPalette).toBe(true);
			expect(repeatedOverlay).toBe(true);
			expect(stableColors).toBe(3);
			// The frame-array pass runs the default smallest mode.
			expect(prepareEncode).toHaveBeenLastCalledWith(
				8,
				1,
				1,
				2,
				0,
				0,
				128,
				false,
				true,
				false,
			);
			expect(prepareLargeEncode).toHaveBeenCalledExactlyOnceWith(
				4 * 1024 * 1024,
				512,
				128,
				16,
				0,
				0,
				128,
				false,
				true,
				false,
			);
			expect(prepareOutputPointer).toHaveBeenCalledTimes(1 + frameArrayPasses);
			expect(reserve).toHaveBeenCalledExactlyOnceWith(4 * 1024 * 1024);
			encodeRgbaGifFrames({
				width: 2,
				height: 1,
				frames,
				frameCount: 2,
				delay: 10,
			});
			expect(prepare).toHaveBeenCalledTimes(1);
			expect(prepareEncode).toHaveBeenCalledTimes(lowResCalls + 1);
			expect(prepareLargeEncode).toHaveBeenCalledTimes(1);
			expect(prepareOutputPointer).toHaveBeenCalledTimes(2 + frameArrayPasses);
			expect(reserve).toHaveBeenCalledTimes(1);
		} finally {
			setWasmCoreModule(module);
		}
	});

	test("matches the general quality encoder byte for byte", () => {
		const options = {
			width: 2,
			height: 1,
			frames,
			frameCount: 2,
			delay: Uint16Array.of(3, 7),
			loop: 0,
			alphaThreshold: 128,
		} as const;
		for (const independentFrames of [false, true]) {
			const encoded = encodeRgbaGifFrames({ ...options, independentFrames });
			const expected = encodeRgbaGifFramesGeneral({
				...options,
				backend: "wasm",
				quantization: "quality",
				paletteMode: "global",
				...(independentFrames ? { delta: false } : {}),
			});

			expect(encoded).toStrictEqual(expected);
		}
	});

	test.each(frameInputCases)("accepts %s", (_name, createFrames) => {
		const options = {
			width: 2,
			height: 1,
			frameCount: 2,
			delay: Uint16Array.of(3, 7),
			loop: 0,
			alphaThreshold: 128,
		} as const;
		expect(
			encodeRgbaGifFrames({ ...options, frames: createFrames() }),
		).toStrictEqual(encodeRgbaGifFrames({ ...options, frames }));
	});

	test("can switch repeatedly between constant and per-frame delays", () => {
		for (const delay of [10, Uint16Array.of(3, 7), 5, Uint16Array.of(11, 13)]) {
			const reader = new GifReader(
				encodeRgbaGifFrames({
					width: 2,
					height: 1,
					frames,
					frameCount: 2,
					delay,
					loop: 0,
				}),
			);
			const expected = typeof delay === "number" ? [delay, delay] : [...delay];
			expect([reader.frameInfo(0).delay, reader.frameInfo(1).delay]).toEqual(
				expected,
			);
		}
	});

	test("normalizes an equal delay array to the constant-delay encoding path", () => {
		const options = {
			width: 2,
			height: 1,
			frames,
			frameCount: 2,
			loop: 0,
		} as const;
		expect(
			encodeRgbaGifFrames({ ...options, delay: Uint16Array.of(11, 11) }),
		).toStrictEqual(encodeRgbaGifFrames({ ...options, delay: 11 }));
	});
});

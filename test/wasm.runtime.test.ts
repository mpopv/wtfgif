import { createHash } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { prepareQualityEncoderRuntime } from "../src/encoder/quality";
import * as wtfgif from "../src/index";
import {
	cleanupWasm,
	getWasmStatus,
	initializeGlobalWasm,
	initializeWasmModule,
	setWasmCoreModule,
} from "../src/wasm/runtime";
import { supportsWasmSimd } from "../src/wasm/simd";
import { createFakeWasmCoreModule } from "./helpers/fake-wasm";

const fakeCoreModule = createFakeWasmCoreModule();

afterEach(() => {
	cleanupWasm();
});

describe("WebAssembly runtime integration", () => {
	test("accepts a provided core module through the initializer", async () => {
		cleanupWasm();
		await initializeGlobalWasm(fakeCoreModule);

		expect(getWasmStatus()).toMatchObject({
			supported: true,
			initialized: true,
		});
	});

	test("does not execute unrelated work during initialization", async () => {
		const reencodeCall = vi.fn(() => new Uint8Array());
		const remuxCall = vi.fn(() => new Uint8Array());
		const decodeCall = vi.fn(() => new Uint32Array());
		await initializeGlobalWasm(
			createFakeWasmCoreModule({
				reencode_gif_pixel_perfect: reencodeCall,
				remux_gif_pixel_perfect: remuxCall,
				decode_all_rgba: decodeCall,
			}),
		);

		expect(reencodeCall).not.toHaveBeenCalled();
		expect(remuxCall).not.toHaveBeenCalled();
		expect(decodeCall).not.toHaveBeenCalled();
	});

	test("initializes statically imported bindings for edge runtimes", async () => {
		const init = vi.fn(async () => undefined);
		const module = { ...fakeCoreModule, default: init };
		const compiledModule = {} as WebAssembly.Module;

		await initializeWasmModule(module, compiledModule);

		expect(init).toHaveBeenCalledWith({ module_or_path: compiledModule });
		expect(getWasmStatus().initialized).toBe(true);
	});

	test("cleanup disables the configured core", () => {
		setWasmCoreModule(fakeCoreModule);
		expect(getWasmStatus().initialized).toBe(true);

		cleanupWasm();
		expect(getWasmStatus().initialized).toBe(false);
	});

	test("prepares global and local compression once per module", () => {
		const full = vi.fn(
			fakeCoreModule.encode_rgba_quality_gif_constant_delay_scratch_from_input,
		);
		const global = vi.fn(
			fakeCoreModule.encode_rgba_quality_low_res_constant_delay_scratch_from_input,
		);
		const encode = vi.fn(
			fakeCoreModule.encode_rgba_gif_advanced_scratch_from_input,
		);
		const module = createFakeWasmCoreModule({
			encode_rgba_quality_gif_constant_delay_scratch_from_input: full,
			encode_rgba_quality_low_res_constant_delay_scratch_from_input: global,
			encode_rgba_gif_advanced_scratch_from_input: encode,
		});
		try {
			wtfgif.setWasmCoreModule(module);
			const fullCalls = full.mock.calls.length;
			const globalCalls = global.mock.calls.length;
			// The last two flags select dictionary compression and nearest mapping.
			expect(
				full.mock.calls.some((args) => args[0] > 4_000_000 && args[8]),
			).toBe(true);
			expect(global.mock.calls.some((args) => args[0] > 0 && args[9])).toBe(
				true,
			);
			const calls = encode.mock.calls.length;
			expect(new Set(encode.mock.calls.map((args) => args[10]))).toEqual(
				new Set([1, 2]),
			);
			wtfgif.setWasmCoreModule(module);
			expect(full).toHaveBeenCalledTimes(fullCalls);
			expect(global).toHaveBeenCalledTimes(globalCalls);
			expect(encode).toHaveBeenCalledTimes(calls);
			wtfgif.cleanupWasm();
			wtfgif.setWasmCoreModule(module);
			expect(full).toHaveBeenCalledTimes(2 * fullCalls);
			expect(global).toHaveBeenCalledTimes(2 * globalCalls);
			expect(encode).toHaveBeenCalledTimes(2 * calls);
		} finally {
			wtfgif.cleanupWasm();
		}
	});

	test("writes the same preparation images after Wasm memory grows", () => {
		function images(grow: boolean) {
			const memory = new WebAssembly.Memory({ initial: 64 });
			const hashes: string[] = [];
			function capture(length: number) {
				const pixels = new Uint8Array(memory.buffer, 0, length);
				hashes.push(createHash("sha256").update(pixels).digest("hex"));
				if (grow) memory.grow(1);
				return 0;
			}
			const module = createFakeWasmCoreModule({
				wasm_memory: () => memory,
				encode_rgba_quality_gif_constant_delay_scratch_from_input: capture,
				encode_rgba_quality_low_res_constant_delay_scratch_from_input: capture,
			});
			prepareQualityEncoderRuntime(module, memory, 0);
			return hashes;
		}
		const expected = images(false);
		expect(expected.length).toBeGreaterThan(1);
		expect(images(true)).toEqual(expected);
	});

	test("prepares dictionary compression for a cropped change on an opaque canvas", () => {
		const memory = new WebAssembly.Memory({ initial: 64 });
		let cropped = false;
		const module = createFakeWasmCoreModule({
			wasm_memory: () => memory,
			encode_rgba_quality_low_res_constant_delay_scratch_from_input: (
				_length,
				width,
				height,
				count,
				_delay,
				_loop,
				_threshold,
				_independent,
				smallest,
			) => {
				if (!smallest || count < 2 || cropped) return 0;
				const area = width * height;
				const pixels = new Uint32Array(memory.buffer, 0, area * 2);
				if (!pixels.every((color) => color >>> 24 === 255)) return 0;
				const first = pixels.subarray(0, area);
				const changed = (color: number, i: number) =>
					color !== pixels[area + i];
				// A fixed strip limits the change to at most 75% of the canvas.
				cropped =
					first.some(changed) &&
					first.every(
						(color, i) => (i % width) * 4 < width * 3 || !changed(color, i),
					);
				return 0;
			},
		});
		try {
			wtfgif.setWasmCoreModule(module);
			expect(cropped).toBe(true);
		} finally {
			wtfgif.cleanupWasm();
		}
	});

	test("cleanup and initialization control all encoders in the full package", async () => {
		const options = {
			width: 1,
			height: 1,
			frames: Uint8Array.of(0, 0, 255, 255),
			backend: "wasm",
		} as const;
		await wtfgif.initializeWasmGlobally();
		const result = wtfgif.encodeRgbaGifFrames(options);
		wtfgif.cleanupWasm();
		expect(wtfgif.getWasmStatus().initialized).toBe(false);
		for (const quantization of ["quality", "exact"] as const) {
			expect(() =>
				wtfgif.encodeRgbaGifFrames({ ...options, quantization }),
			).toThrow(/not initialized/);
		}
		await wtfgif.initializeWasmGlobally();
		expect(wtfgif.encodeRgbaGifFrames(options)).toStrictEqual(result);
		wtfgif.cleanupWasm();
	});

	test("reports runtime WebAssembly capabilities", () => {
		expect(getWasmStatus()).toMatchObject({
			supported: typeof WebAssembly !== "undefined",
			simd: supportsWasmSimd(),
		});
	});
});

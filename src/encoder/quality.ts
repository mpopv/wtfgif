import type { WasmQualityCoreModule } from "../types";
import {
	checkedDimensions,
	checkedFrameCount,
	checkedMapping,
	checkedU8,
	checkedU16,
} from "../utils/validate";
import { getWasmQualityCoreModule } from "../wasm/qualityRuntime";

const DEFAULT_ALPHA_THRESHOLD = 128;
const QUALITY_LOW_RES_BYTE_LIMIT = 1_000_000 * 4;
export const QUALITY_INITIAL_INPUT_CAPACITY = 4 * 1024 * 1024;
const QUALITY_LARGE_TIER_PIXEL_COUNT = QUALITY_INITIAL_INPUT_CAPACITY / 4;
const QUALITY_TIER_PIXEL_COUNT = 128 * 128 * 8;

let scratchModule: WasmQualityCoreModule | null = null;
let scratchMemory: WebAssembly.Memory | null = null;
let scratchPointer = 0;
let scratchCapacity = 0;
const PREPARE_FRAME_ARRAY_OPTIONS: EncodeRgbaGifFramesOptions = {
	width: 1,
	height: 1,
	frames: [Uint8Array.of(16, 32, 48, 255), Uint8Array.of(64, 80, 96, 255)],
	delay: 0,
	loop: 0,
};

export type RgbaGifFrame = Uint8Array | Uint8ClampedArray;
export type RgbaGifFrames = RgbaGifFrame | RgbaGifFrame[];
export type GifFrameDelay = number | readonly number[] | Uint16Array;
/**
 * `"smallest"`, the default, codes each image with both the run-aware stream
 * and full-dictionary LZW and keeps the shorter result. `"fastest"` writes only
 * the run-aware stream, in about half the time. Both decode to the same pixels.
 */
export type GifEncodeMode = "fastest" | "smallest";

/** The single quality-first contract exposed by `wtfgif/encode`. */
export interface EncodeRgbaGifFramesOptions {
	width: number;
	height: number;
	frames: RgbaGifFrames;
	frameCount?: number;
	delay?: GifFrameDelay;
	loop?: number | null;
	alphaThreshold?: number;
	/**
	 * Write each frame as a full-canvas image for editing or reordering.
	 * Otherwise, the encoder can crop transparent margins and reuse earlier frames.
	 */
	independentFrames?: boolean;
	/** Optimize output size (`"smallest"`, the default) or encode time. */
	mode?: GifEncodeMode;
	/**
	 * By default, pixels in each histogram cell share one palette entry.
	 * Use "nearest" to minimize squared RGB error for each opaque pixel.
	 * This takes more time and can increase the file size.
	 */
	mapping?: "cell" | "nearest";
}

export let encodeRgbaGifFrames: (
	options: EncodeRgbaGifFramesOptions,
) => Uint8Array = encodeRgbaGifFramesUnprepared;

// Each warmup pattern repeats. Generate one period, then double the filled
// region with each copy. copyWithin truncates the last copy at the end.
function repeatPattern(pixels: Uint32Array, period: number): void {
	for (let filled = period; filled < pixels.length; filled *= 2) {
		pixels.copyWithin(filled, 0, filled);
	}
}

function fillHistogram(
	pixels: Uint32Array,
	colors: number,
	clearStart?: number,
): void {
	for (let pixel = 0; pixel < colors; pixel += 1) {
		const cell = (pixel * 4051) % colors;
		const red = ((cell >> 8) << 4) | 8;
		const green = (((cell >> 4) & 15) << 4) | 8;
		const blue = ((cell & 15) << 4) | 8;
		pixels[pixel] = 0xff000000 | (blue << 16) | (green << 8) | red;
	}
	repeatPattern(pixels, colors);
	if (clearStart !== undefined) {
		for (let pixel = clearStart; pixel < pixels.length; pixel += 31) {
			pixels[pixel] = 0;
		}
	}
}

export function prepareQualityEncoderRuntime(
	module: WasmQualityCoreModule,
	memory: WebAssembly.Memory,
	inputPointer: number,
): void {
	// Each encode can grow Wasm memory and detach the previous view.
	// Read the current buffer before writing each new sample.
	const inputPixels = (length = QUALITY_TIER_PIXEL_COUNT) =>
		new Uint32Array(memory.buffer, inputPointer, length);
	const largeTierPixels = inputPixels(QUALITY_LARGE_TIER_PIXEL_COUNT);
	// Each frame has 65,536 pixels. Use one fewer than 32,768 colors
	// so successive frames start at different points in the pattern.
	const largePeriod = 32767;
	for (let pixel = 0; pixel < largePeriod; pixel += 1) {
		const cell = (pixel * 32429) & 32767;
		const red = ((cell >> 10) << 3) | 4;
		const green = (((cell >> 5) & 31) << 3) | 4;
		const blue = ((cell & 31) << 3) | 4;
		largeTierPixels[pixel] = 0xff000000 | (blue << 16) | (green << 8) | red;
	}
	repeatPattern(largeTierPixels, largePeriod);
	// Fill the input buffer. Use several frames so the trial dictionary
	// fits in the output buffer for the complete animation.
	module.encode_rgba_quality_gif_constant_delay_scratch_from_input(
		QUALITY_LARGE_TIER_PIXEL_COUNT * 4,
		512,
		128,
		16,
		0,
		0,
		DEFAULT_ALPHA_THRESHOLD,
		false,
		true,
		false,
	);

	const tierPixels = inputPixels();
	// Prepare nearest-color mapping on the opaque split-pair image.
	// Its scratch space can be reused by the mixed-alpha images below.
	for (let pixel = 0; pixel < 2048 * 2; pixel += 1) {
		const pair = pixel >> 1;
		const split = pair % 4 === 2 ? pixel & 1 : 0;
		const cell = (pair * 73 + split) & 2047;
		const red = ((cell >> 8) << 4) | 8;
		const green = (((cell >> 4) & 15) << 4) | 8;
		const blue = ((cell & 15) << 4) | 8;
		tierPixels[pixel] = 0xff000000 | (blue << 16) | (green << 8) | red;
	}
	repeatPattern(tierPixels, 2048 * 2);
	module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
		QUALITY_TIER_PIXEL_COUNT * 4,
		128,
		128,
		8,
		0,
		0,
		DEFAULT_ALPHA_THRESHOLD,
		false,
		false,
		true,
	);
	// Tier the ordinary leading-opaque mixed-alpha scanner separately from the
	// clear-canvas scanner below. Both feeds are source-independent and the
	// clear-canvas feed remains last so its reusable data state is unchanged.
	fillHistogram(inputPixels(), 2048, 1);
	module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
		QUALITY_TIER_PIXEL_COUNT * 4,
		128,
		128,
		8,
		0,
		0,
		DEFAULT_ALPHA_THRESHOLD,
		false,
		false,
		false,
	);
	// Tier the normal-resolution Wu planner used once a 4-bit histogram has
	// more than 2,048 occupied cells. Unequal deterministic cell counts avoid
	// the separate Cartesian-grid shortcut.
	fillHistogram(inputPixels(), 2560);
	module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
		QUALITY_TIER_PIXEL_COUNT * 4,
		128,
		128,
		8,
		0,
		0,
		DEFAULT_ALPHA_THRESHOLD,
		false,
		false,
		false,
	);
	fillHistogram(inputPixels(), 2048, 0);
	// Prepare the dictionary on the first of four passes.
	for (let iteration = 0; iteration < 4; iteration += 1) {
		module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
			QUALITY_TIER_PIXEL_COUNT * 4,
			128,
			128,
			8,
			0,
			0,
			DEFAULT_ALPHA_THRESHOLD,
			false,
			iteration === 0,
			false,
		);
	}

	const gridPixelCount = 8 * 12 * 16;
	const gridPixels = inputPixels(gridPixelCount);
	for (let pixel = 0; pixel < gridPixelCount; pixel += 1) {
		const red = ((pixel % 8) << 5) | 16;
		const green = (((Math.floor(pixel / 8) % 12) << 4) | 8) & 255;
		const blue = ((Math.floor(pixel / (8 * 12)) << 4) | 8) & 255;
		gridPixels[pixel] = 0xff000000 | (blue << 16) | (green << 8) | red;
	}
	for (let iteration = 0; iteration < 3; iteration += 1) {
		module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
			gridPixelCount * 4,
			32,
			16,
			3,
			0,
			0,
			DEFAULT_ALPHA_THRESHOLD,
			false,
			false,
			false,
		);
	}

	// Tier the quantized direct-cell route separately from the exact-source
	// route. Three shades per 4-bit cell create more than 256 exact RGB values
	// while collapsing to 128 histogram representatives.
	const directPixelCount = 32 * 16 * 2;
	const directPixels = inputPixels(directPixelCount);
	const directShades = [2, 8, 14];
	for (let pixel = 0; pixel < directPixelCount; pixel += 1) {
		const cell = (pixel * 73) & 127;
		const shade = directShades[Math.floor(pixel / 128) % 3]!;
		const red = ((cell >> 4) << 4) | shade;
		const green = (((cell >> 2) & 3) << 4) | shade;
		const blue = ((cell & 3) << 4) | shade;
		directPixels[pixel] = 0xff000000 | (blue << 16) | (green << 8) | red;
	}
	for (let iteration = 0; iteration < 3; iteration += 1) {
		module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
			directPixelCount * 4,
			32,
			16,
			2,
			0,
			0,
			DEFAULT_ALPHA_THRESHOLD,
			false,
			false,
			false,
		);
	}
	// A transparent input with all 256 coarse cells exercises the exact
	// one-cell merge selected when transparency leaves 255 palette slots.
	const singleMergePixelCount = 32 * 16 * 2;
	const singleMergePixels = inputPixels(singleMergePixelCount);
	for (let pixel = 0; pixel < singleMergePixelCount; pixel += 1) {
		const cell = pixel & 255;
		const red = ((cell >> 5) << 5) | 16;
		const green = (((cell >> 2) & 7) << 5) | 16;
		const blue = ((cell & 3) << 6) | 32;
		const alpha = pixel < 768 ? 255 : 0;
		singleMergePixels[pixel] =
			(alpha << 24) | (blue << 16) | (green << 8) | red;
	}
	for (let iteration = 0; iteration < 3; iteration += 1) {
		module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
			singleMergePixelCount * 4,
			32,
			16,
			2,
			0,
			0,
			DEFAULT_ALPHA_THRESHOLD,
			false,
			false,
			false,
		);
	}

	// Four copies of each of 256 colors prepare the dictionary for
	// adjacent slots. The large sample uses the spread layout.
	const fullPalette = inputPixels();
	for (let pixel = 0; pixel < 1024; pixel += 1) {
		fullPalette[pixel] =
			0xff000000 | (Math.imul(pixel >>> 2, 16777619) & 0xffffff);
	}
	repeatPattern(fullPalette, 1024);
	module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
		QUALITY_TIER_PIXEL_COUNT * 4,
		128,
		128,
		8,
		0,
		0,
		DEFAULT_ALPHA_THRESHOLD,
		false,
		true,
		false,
	);

	const exactPixelCount = 128 * 128 * 12;
	const exactPixels = inputPixels(exactPixelCount);
	const exactPalette = [
		0xff20100c, 0xff30c4f5, 0xff6f47ef, 0xffb28a11, 0xffa0d606, 0xffffffff,
		0xff5634a2, 0xff18b070,
	];
	// Keep the left half transparent. Two alternating frames prepare
	// the change scan and the copy of a repeated overlay.
	const period = 128 * 128 * 2;
	for (let pixel = 0; pixel < period; pixel += 1) {
		const x = pixel & 127;
		const y = (pixel >> 7) & 127;
		const frame = pixel >> 14;
		exactPixels[pixel] =
			x < 64 ? 0 : exactPalette[((x >> 3) + (y >> 3) + frame * 3) & 7]!;
	}
	repeatPattern(exactPixels, period);
	for (let iteration = 0; iteration < 4; iteration += 1) {
		module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
			exactPixelCount * 4,
			128,
			128,
			12,
			0,
			0,
			DEFAULT_ALPHA_THRESHOLD,
			false,
			false,
			false,
		);
	}
	// Keep the right quarter fixed. Changes at both corners would skip the
	// row scan and leave the cropped image and fill paths unprepared.
	const stablePixels = inputPixels(exactPixelCount);
	for (let pixel = 0; pixel < 128 * 128 * 3; pixel += 1) {
		const x = pixel & 127;
		const y = (pixel >> 7) & 127;
		const frame = x < 96 ? pixel >> 14 : 0;
		stablePixels[pixel] = exactPalette[((x >> 4) + (y >> 4) + frame) % 3]!;
	}
	repeatPattern(stablePixels, 128 * 128 * 3);
	// Smallest mode prepares both compression methods on cropped frames.
	module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
		exactPixelCount * 4,
		128,
		128,
		12,
		0,
		0,
		DEFAULT_ALPHA_THRESHOLD,
		false,
		true,
		false,
	);
}

export function prepareQualityWasmEncoderModule(
	module: WasmQualityCoreModule | null,
): void {
	if (module === scratchModule && scratchMemory) {
		encodeRgbaGifFrames = encodeRgbaGifFramesPrepared;
		return;
	}
	scratchModule = module;
	scratchMemory = module?.wasm_memory() ?? null;
	if (module && scratchMemory) {
		module.prepare_quality_encoder_code();
		// Enter the actual exported shims with an empty sentinel during explicit
		// initialization. Wasm returns before touching reusable image state.
		module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
			0,
			1,
			1,
			0,
			0,
			0,
			DEFAULT_ALPHA_THRESHOLD,
			false,
			false,
			false,
		);
		module.gif_output_scratch_ptr();
		scratchPointer = module.indexed_lzw_input_scratch_reserve(
			QUALITY_INITIAL_INPUT_CAPACITY,
		);
		scratchCapacity = QUALITY_INITIAL_INPUT_CAPACITY;
		prepareQualityEncoderRuntime(module, scratchMemory, scratchPointer);
		// Exercise JavaScript validation and the frame copy loop with fixed
		// 1x1 frames. Sixteen calls reduced the time for small animations.
		for (let pass = 0; pass < 16; pass++) {
			encodeRgbaGifFramesPrepared(PREPARE_FRAME_ARRAY_OPTIONS);
		}
		encodeRgbaGifFrames = encodeRgbaGifFramesPrepared;
		return;
	}
	scratchPointer = 0;
	scratchCapacity = 0;
	encodeRgbaGifFrames = encodeRgbaGifFramesUnprepared;
}

function encodeRgbaGifFramesUnprepared(
	options: EncodeRgbaGifFramesOptions,
): Uint8Array {
	const module = getWasmQualityCoreModule();
	if (!module) {
		throw new Error("The wtfgif WebAssembly encoder is not initialized.");
	}
	prepareQualityWasmEncoderModule(module);
	return encodeRgbaGifFramesPrepared(options);
}

function encodeRgbaGifFramesPrepared(
	options: EncodeRgbaGifFramesOptions,
): Uint8Array {
	const module = scratchModule!;
	checkedMapping(options.mapping);

	const width = options.width | 0;
	const height = options.height | 0;
	const frameByteSize = width * height * 4;
	const frames = options.frames;
	const requestedDelay = options.delay;
	const framesAreUint8 = frames instanceof Uint8Array;
	if (
		(framesAreUint8 || frames instanceof Uint8ClampedArray) &&
		(requestedDelay === undefined || typeof requestedDelay === "number")
	) {
		const frameCount =
			(options.frameCount === undefined
				? frames.length / frameByteSize
				: options.frameCount) | 0;
		const inputLength = frameByteSize * frameCount;
		const requestedLoop = options.loop ?? -1;
		const requestedAlphaThreshold =
			options.alphaThreshold ?? DEFAULT_ALPHA_THRESHOLD;
		const delay = (requestedDelay ?? 0) | 0;
		const loop = requestedLoop | 0;
		const alphaThreshold = requestedAlphaThreshold | 0;
		const independentFrames = options.independentFrames === true;
		const smallest = isSmallestMode(options.mode);
		// `| 0` keeps the checks cheap; comparing with the original values
		// rejects fractions, NaN, non-numbers, and values that wrapped.
		if (
			width !== options.width ||
			height !== options.height ||
			(width - 1) >>> 0 >= 65535 ||
			(height - 1) >>> 0 >= 65535 ||
			(options.frameCount !== undefined && frameCount !== options.frameCount) ||
			frameCount <= 0 ||
			frames.length !== inputLength ||
			delay !== (requestedDelay ?? 0) ||
			delay >>> 0 > 65535 ||
			loop !== requestedLoop ||
			(options.loop != null && loop >>> 0 > 65535) ||
			alphaThreshold !== requestedAlphaThreshold ||
			alphaThreshold >>> 0 > 255
		) {
			throwInvalidContiguousOptions(options, frames.length);
		}
		const memory = scratchMemory!;
		if (scratchCapacity < inputLength) {
			scratchPointer = module.indexed_lzw_input_scratch_reserve(inputLength);
			scratchCapacity = inputLength;
		}
		new Uint8Array(memory.buffer, scratchPointer, inputLength).set(
			framesAreUint8
				? frames
				: new Uint8Array(frames.buffer, frames.byteOffset, frames.byteLength),
		);
		const outputLength =
			inputLength <= QUALITY_LOW_RES_BYTE_LIMIT
				? module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
						inputLength,
						width,
						height,
						frameCount,
						delay,
						loop,
						alphaThreshold,
						independentFrames,
						smallest,
						options.mapping === "nearest",
					)
				: module.encode_rgba_quality_gif_constant_delay_scratch_from_input(
						inputLength,
						width,
						height,
						frameCount,
						delay,
						loop,
						alphaThreshold,
						independentFrames,
						smallest,
						options.mapping === "nearest",
					);
		if (outputLength === 0) throw new Error("Wasm quality encoding failed.");
		const outputView = new Uint8Array(
			memory.buffer,
			module.gif_output_scratch_ptr(),
			outputLength,
		);
		return new Uint8Array(outputView);
	}
	checkedDimensions(options.width, options.height);

	return encodeRgbaGifFramesFallback(
		options,
		module,
		width,
		height,
		frameByteSize,
	);
}

function throwInvalidContiguousOptions(
	options: EncodeRgbaGifFramesOptions,
	frameBytes: number,
): never {
	checkedDimensions(options.width, options.height);
	const frameByteSize = options.width * options.height * 4;
	const frameCount =
		options.frameCount === undefined
			? frameBytes / frameByteSize
			: checkedFrameCount(options.frameCount);
	if (
		!Number.isInteger(frameCount) ||
		frameCount <= 0 ||
		frameBytes !== frameByteSize * frameCount
	) {
		throw new Error("RGBA frame stream length does not match dimensions.");
	}
	if (typeof options.delay === "number") {
		checkedU16(options.delay, "Delay invalid.");
	}
	if (options.loop != null) {
		checkedU16(options.loop, "Loop count invalid.");
	}
	checkedU8(
		options.alphaThreshold ?? DEFAULT_ALPHA_THRESHOLD,
		"Alpha threshold invalid.",
	);
	throw new Error("Invalid encode options.");
}

function encodeRgbaGifFramesFallback(
	options: EncodeRgbaGifFramesOptions,
	module: WasmQualityCoreModule,
	width: number,
	height: number,
	frameByteSize: number,
): Uint8Array {
	const frameCount = getFrameCount(
		options.frames,
		frameByteSize,
		options.frameCount,
	);
	const inputLength = frameByteSize * frameCount;
	const delay = normalizeDelays(options.delay, frameCount);
	const loop =
		options.loop === undefined || options.loop === null
			? -1
			: checkedU16(options.loop, "Loop count invalid.");
	const alphaThreshold = checkedU8(
		options.alphaThreshold ?? DEFAULT_ALPHA_THRESHOLD,
		"Alpha threshold invalid.",
	);
	const independentFrames = options.independentFrames === true;
	const smallest = isSmallestMode(options.mode);

	const memory = scratchMemory;
	if (!memory) {
		throw new Error("The wtfgif WebAssembly encoder has no memory export.");
	}
	if (scratchCapacity < inputLength) {
		scratchPointer = module.indexed_lzw_input_scratch_reserve(inputLength);
		scratchCapacity = inputLength;
	}
	const input = new Uint8Array(memory.buffer, scratchPointer, inputLength);
	copyFrames(input, options.frames, frameByteSize, frameCount);
	let delayCount = 0;
	if (typeof delay !== "number") {
		delayCount = delay.length;
		const delayPointer = module.quality_delay_scratch_reserve(
			inputLength,
			delayCount,
		);
		new Uint16Array(memory.buffer, delayPointer, delayCount).set(delay);
	}

	const outputLength =
		typeof delay === "number"
			? inputLength <= QUALITY_LOW_RES_BYTE_LIMIT
				? module.encode_rgba_quality_low_res_constant_delay_scratch_from_input(
						inputLength,
						width,
						height,
						frameCount,
						delay,
						loop,
						alphaThreshold,
						independentFrames,
						smallest,
						options.mapping === "nearest",
					)
				: module.encode_rgba_quality_gif_constant_delay_scratch_from_input(
						inputLength,
						width,
						height,
						frameCount,
						delay,
						loop,
						alphaThreshold,
						independentFrames,
						smallest,
						options.mapping === "nearest",
					)
			: module.encode_rgba_quality_gif_scratch_from_input(
					inputLength,
					width,
					height,
					frameCount,
					delayCount,
					loop,
					alphaThreshold,
					independentFrames,
					smallest,
					options.mapping === "nearest",
				);
	if (outputLength === 0) throw new Error("Wasm quality encoding failed.");
	const outputView = new Uint8Array(
		memory.buffer,
		module.gif_output_scratch_ptr(),
		outputLength,
	);
	return new Uint8Array(outputView);
}

function isSmallestMode(mode: GifEncodeMode | undefined): boolean {
	if (mode === undefined || mode === "smallest") return true;
	if (mode === "fastest") return false;
	throw new Error('Mode must be "fastest" or "smallest".');
}

export function getFrameCount(
	frames: RgbaGifFrames,
	frameByteSize: number,
	requestedCount: number | undefined,
): number {
	if (isFrame(frames)) {
		if (requestedCount !== undefined) {
			const count = checkedFrameCount(requestedCount);
			if (frames.length !== frameByteSize * count) {
				throw new Error("RGBA frame stream length does not match dimensions.");
			}
			return count;
		}
		if (frames.length === 0 || frames.length % frameByteSize !== 0) {
			throw new Error("RGBA frame stream length does not match dimensions.");
		}
		return frames.length / frameByteSize;
	}

	if (requestedCount !== undefined && requestedCount !== frames.length) {
		throw new Error("Frame count does not match frames length.");
	}
	if (frames.length === 0) {
		throw new Error("Frame count must be greater than zero.");
	}
	for (const frame of frames) {
		if (frame.length < frameByteSize) {
			throw new Error("Not enough pixels for the frame size.");
		}
	}
	return frames.length;
}

export function copyFrames(
	output: Uint8Array,
	frames: RgbaGifFrames,
	frameByteSize: number,
	frameCount: number,
): void {
	if (isFrame(frames)) {
		output.set(asUint8Array(frames));
		return;
	}
	for (let frame = 0; frame < frameCount; frame++) {
		const source = frames[frame]!;
		output.set(
			source.length === frameByteSize
				? source
				: source.subarray(0, frameByteSize),
			frame * frameByteSize,
		);
	}
}

export function isFrame(value: RgbaGifFrames): value is RgbaGifFrame {
	return value instanceof Uint8Array || value instanceof Uint8ClampedArray;
}

export function asUint8Array(frame: RgbaGifFrame): Uint8Array {
	return frame instanceof Uint8Array
		? frame
		: new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
}

function normalizeDelays(
	delay: GifFrameDelay | undefined,
	frameCount: number,
): number | Uint16Array {
	if (delay === undefined) return 0;
	if (typeof delay === "number") return checkedU16(delay, "Delay invalid.");
	if (delay.length !== frameCount) {
		throw new Error("Delay count does not match frame count.");
	}
	const first = checkedU16(delay[0] ?? 0, "Delay invalid.");
	for (let frame = 1; frame < frameCount; frame++) {
		const current = checkedU16(delay[frame] ?? 0, "Delay invalid.");
		if (current === first) continue;
		const normalized = new Uint16Array(frameCount);
		normalized.fill(first, 0, frame);
		normalized[frame] = current;
		for (let remaining = frame + 1; remaining < frameCount; remaining++) {
			normalized[remaining] = checkedU16(
				delay[remaining] ?? 0,
				"Delay invalid.",
			);
		}
		return normalized;
	}
	return first;
}

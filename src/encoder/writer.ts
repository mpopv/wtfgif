import { GIF } from "../constants/gif";
import { getNativeAddonModule } from "../native/encodeRuntime";
import type {
	FrameOptions,
	GifBinary,
	GifOptions,
	PaletteRGB,
	WasmEncodeCoreModule,
} from "../types";
import { writeNetscapeLoopCount } from "../utils/netscape";
import { checkPalette, log2Pow2 } from "../utils/palette";
import { findChangedRect, type PixelRect } from "../utils/pixels";
import {
	checkedDimensions,
	checkedFrameCount,
	checkedMapping,
	checkedU8,
	checkedU16,
} from "../utils/validate";
import { getWasmEncodeCoreModule } from "../wasm/encodeRuntime";
import type {
	GifEncodeMode,
	GifFrameDelay,
	EncodeRgbaGifFramesOptions as QualityOptions,
	RgbaGifFrames,
} from "./quality";
import {
	asUint8Array,
	copyFrames,
	getFrameCount as getRgbaFrameCount,
	isFrame as isRgbaFrame,
	prepareQualityEncoderRuntime,
	QUALITY_INITIAL_INPUT_CAPACITY,
} from "./quality";

// Below this size the call into Wasm can cost more than packing the indices.
const WASM_LZW_MIN_INDEX_COUNT = 64;
const WASM_LZW_LOAD_INDEX_COUNT = 8192;
const TRANSPARENT_ALPHA_THRESHOLD = 128;
let lzwScratchMemoryModule: WasmEncodeCoreModule | null = null;
let lzwScratchMemory: WebAssembly.Memory | null = null;
let lzwInputScratchPointer = 0;
let lzwInputScratchCapacity = 0;
const EMPTY_PALETTE_UINT32 = new Uint32Array(0);
const EMPTY_PALETTE: PaletteRGB = [];
let uniformDelayCache = new Uint16Array(0);
let uniformDelayCacheValue = -1;

function copyRgbaFramesToWasmScratch(
	wasmCore: WasmEncodeCoreModule,
	frames: RgbaGifFrames,
	frameByteSize: number,
	frameCount: number,
): WebAssembly.Memory | null {
	bindEncoderMemory(wasmCore);
	const inputLength = frameByteSize * frameCount;
	const scratchMemory = lzwScratchMemory;
	if (!scratchMemory) return null;
	if (lzwInputScratchCapacity < inputLength) {
		lzwInputScratchPointer =
			wasmCore.indexed_lzw_input_scratch_reserve(inputLength);
		lzwInputScratchCapacity = inputLength;
	}
	const input = new Uint8Array(
		scratchMemory.buffer,
		lzwInputScratchPointer,
		inputLength,
	);
	copyFrames(input, frames, frameByteSize, frameCount);
	return scratchMemory;
}

function bindEncoderMemory(wasmCore: WasmEncodeCoreModule | null): void {
	if (lzwScratchMemoryModule === wasmCore) return;
	lzwScratchMemoryModule = wasmCore;
	lzwScratchMemory = wasmCore?.wasm_memory() ?? null;
	lzwInputScratchPointer = 0;
	lzwInputScratchCapacity = 0;
}

// Explicit initialization prepares the global encoder first. Each local
// frame uses all 256 palette entries, with no data from an application.
export function prepareWasmEncoderModule(
	wasmCore: WasmEncodeCoreModule | null,
): void {
	if (lzwScratchMemoryModule === wasmCore) return;
	bindEncoderMemory(wasmCore);
	if (!wasmCore || !lzwScratchMemory) return;
	lzwInputScratchPointer = wasmCore.indexed_lzw_input_scratch_reserve(
		QUALITY_INITIAL_INPUT_CAPACITY,
	);
	lzwInputScratchCapacity = QUALITY_INITIAL_INPUT_CAPACITY;
	prepareQualityEncoderRuntime(
		wasmCore,
		lzwScratchMemory,
		lzwInputScratchPointer,
	);

	// Prepare the full, cropped and transparent indexed paths at startup.
	const width = 192;
	const indices = new Uint8Array(width * 16);
	const image = new Uint8Array(128 * 72);
	const target = new Uint8Array(12 * 1024);
	const palette = Array.from({ length: 256 }, (_, i) => i * 0x010101);
	const smallPalette = [0, 1, 2, 3];
	for (let pass = 0; pass < 4; pass++) {
		const writer = new GifWriter(target, width, 16, { palette, loop: 0 });
		indices.fill(0);
		writer.addFrameDelta(indices, { delay: 1 });
		indices[width + 1] = 1;
		indices[9 * width + 10] = 2;
		writer.addFrameDelta(indices, { delay: 1 });
		for (let y = 0; y < 16; y++) indices[y * width + 1] = 2;
		writer.addFrameDelta(indices, { delay: 1 });
		writer.addFrameDelta(indices, { delay: 1, transparent: 0 });
		writer.end();

		// A large manual frame uses the byte-aligned literal writer.
		const manual = new GifWriter(target, 128, 72, { palette: smallPalette });
		manual.addFrame(0, 0, 128, 72, image);
		manual.end();
	}

	// Prepare the local and global encoders for packed and separate frames.
	const pixels = new Uint32Array(16 * 16 * 2);
	for (let i = 0; i < pixels.length; i++) {
		pixels[i] = 0xff000000 | (Math.imul(i, 16777619) & 0xffffff);
	}
	const bytes = new Uint8Array(pixels.buffer);
	const middle = bytes.length / 2;
	const pair = [bytes.subarray(0, middle), bytes.subarray(middle)];
	for (let pass = 0; pass < 16; pass++) {
		// Use one solid frame to prepare the repeated-row scan.
		if (pass === 15) pixels.fill(0xff000000, 0, 16 * 16);
		const input = {
			width: 16,
			height: 16,
			frames: pass < 4 ? bytes : pair,
			delay: 0,
			loop: 0,
			backend: "wasm" as const,
		};
		encodeRgbaGifFrames({
			...input,
			paletteMode: "local",
			mode: pass === 0 ? "smallest" : "fastest",
		});
		if (pass === 0 || pass === 15) encodeRgbaGifFrames(input);
	}
}

export type IndexedGifFrame = Uint8Array | number[];
export type IndexedGifFrames = Uint8Array | IndexedGifFrame[];
export type EncodeIndexedGifFramesBackend =
	| "auto"
	| "wasm"
	| "native-addon"
	| "javascript";
export type GifQuantizationMode = "exact" | "fast" | "quality";
export type GifPaletteMode = "global" | "local";
export type {
	GifEncodeMode,
	GifFrameDelay,
	RgbaGifFrame,
	RgbaGifFrames,
} from "./quality";

export interface EncodeIndexedGifFramesOptions {
	width: number;
	height: number;
	frames: IndexedGifFrames;
	frameCount?: number;
	palette: PaletteRGB;
	delay?: GifFrameDelay;
	loop?: number | null;
	backend?: EncodeIndexedGifFramesBackend;
	delta?: boolean;
}

export interface EncodeRgbaGifFramesOptions extends QualityOptions {
	palette?: PaletteRGB;
	backend?: EncodeIndexedGifFramesBackend;
	/** Enable changed rectangles for global palettes. False requires full frames. */
	delta?: boolean;
	quantization?: GifQuantizationMode;
	paletteMode?: GifPaletteMode;
	/** Local palettes default to fastest. Select smallest for dictionary compression in Wasm. */
	mode?: GifEncodeMode;
}

// The LZW writer inserts transparent runs between the original rows.
type TransparentPadding = {
	next: number; // Position of the next row in the expanded rectangle.
	stride: number;
	length: number;
	color: number;
};

type IndexedSourceRect = {
	data: IndexedGifFrame;
	offset: number;
	width: number;
	height: number;
	stride: number;
	length: number;
};

function resolveEncoderBackends(backend: EncodeIndexedGifFramesBackend) {
	const nativeAddon =
		backend === "auto" || backend === "native-addon"
			? getNativeAddonModule()
			: null;
	const wasmCore =
		backend === "auto" || backend === "wasm" ? getWasmEncodeCoreModule() : null;
	if (backend === "native-addon" && !nativeAddon) {
		throw new Error("The wtfgif native addon is not installed.");
	}
	if (backend === "wasm" && !wasmCore) {
		throw new Error("The wtfgif WebAssembly encoder is not initialized.");
	}
	return { nativeAddon, wasmCore };
}

export function encodeIndexedGifFrames(
	options: EncodeIndexedGifFramesOptions,
): Uint8Array {
	checkedDimensions(options.width, options.height);
	const width = options.width;
	const height = options.height;

	const colorCount = checkPalette(options.palette);
	const frameSize = width * height;
	const frameCount = getIndexedFrameCount(
		options.frames,
		frameSize,
		options.frameCount,
	);
	const delays = normalizeFrameDelays(options.delay, frameCount);
	const loop =
		options.loop === undefined || options.loop === null
			? null
			: checkedU16(options.loop, "Loop count invalid.");
	const backend = options.backend ?? "auto";
	const { nativeAddon, wasmCore } = resolveEncoderBackends(backend);
	const delta = options.delta === true;
	const palette = paletteToUint32Array(options.palette);

	if (nativeAddon) {
		const flatFrames = flattenIndexedFrames(
			options.frames,
			frameSize,
			frameCount,
			colorCount,
			false,
		);
		return nativeAddon.encodeIndexedFast(
			flatFrames,
			width,
			height,
			frameCount,
			palette,
			delayArray(delays, frameCount),
			loop === null ? -1 : loop,
			delta,
		);
	}

	if (wasmCore) {
		const flatFrames = flattenIndexedFrames(
			options.frames,
			frameSize,
			frameCount,
			colorCount,
			false,
		);
		if (typeof delays === "number") {
			if (!delta) {
				return encodeIndexedGifWithWasmScratch(
					wasmCore,
					flatFrames,
					width,
					height,
					frameCount,
					palette,
					delays,
					loop === null ? -1 : loop,
				);
			}
			const encode = delta
				? wasmCore.encode_indexed_literal_delta_gif
				: wasmCore.encode_indexed_literal_gif;
			return encode(
				flatFrames,
				width,
				height,
				frameCount,
				palette,
				delays,
				loop === null ? -1 : loop,
			);
		}
		const encode = delta
			? wasmCore.encode_indexed_literal_delta_gif_with_delays
			: wasmCore.encode_indexed_literal_gif_with_delays;
		return encode(
			flatFrames,
			width,
			height,
			frameCount,
			palette,
			delays,
			loop === null ? -1 : loop,
		);
	}

	return encodeIndexedGifFramesJavascript(
		options.frames,
		width,
		height,
		frameSize,
		frameCount,
		options.palette,
		delays,
		loop,
		delta,
	);
}

export function encodeRgbaGifFrames(
	options: EncodeRgbaGifFramesOptions,
): Uint8Array {
	const mode = checkedMode(options.mode);
	checkedMapping(options.mapping);
	if (
		options.delta !== undefined &&
		options.independentFrames === options.delta
	) {
		throw new Error("The delta and independentFrames options conflict.");
	}
	const quality =
		(options.quantization ?? "quality") === "quality" &&
		(options.paletteMode ?? "global") === "global" &&
		options.palette === undefined;
	const nativeQuality =
		quality &&
		options.mapping === undefined &&
		(options.backend === "native-addon" ||
			((options.backend ?? "auto") === "auto" &&
				getNativeAddonModule() !== null));
	const independentFrames =
		options.independentFrames ?? options.delta === false;
	const backend = options.backend ?? "auto";
	if (quality && !nativeQuality && (backend === "wasm" || backend === "auto")) {
		const wasmOutput = encodeRgbaQualityWasm(
			options,
			independentFrames,
			mode !== "fastest",
		);
		if (wasmOutput !== null) return wasmOutput;
	}
	if (options.mapping !== undefined) {
		throw new Error(
			"Mapping requires the global WebAssembly quality encoder without a supplied palette.",
		);
	}
	if (
		mode === "smallest" &&
		!nativeQuality &&
		options.paletteMode !== "local"
	) {
		throw new Error(
			'mode: "smallest" needs the default quality encoder or local palettes in WebAssembly.',
		);
	}
	return encodeRgbaGifFramesGeneral(options, independentFrames);
}

function checkedMode(
	mode: GifEncodeMode | undefined,
): GifEncodeMode | undefined {
	if (mode === undefined || mode === "fastest" || mode === "smallest") {
		return mode;
	}
	throw new Error('Mode must be "fastest" or "smallest".');
}

function encodeRgbaQualityWasm(
	options: EncodeRgbaGifFramesOptions,
	independentFrames: boolean,
	smallest: boolean,
): Uint8Array | null {
	const wasmCore = getWasmEncodeCoreModule();
	if (!wasmCore) return null;
	const frames = options.frames;
	checkedDimensions(options.width, options.height);
	const width = options.width;
	const height = options.height;
	const frameSize = width * height;
	const frameByteSize = frameSize * 4;
	const frameCount = getRgbaFrameCount(
		options.frames,
		frameByteSize,
		options.frameCount,
	);
	const delays = normalizeFrameDelays(options.delay, frameCount);
	const alphaThreshold = normalizeAlphaThreshold(options.alphaThreshold);
	const loop =
		options.loop === undefined || options.loop === null
			? null
			: checkedU16(options.loop, "Loop count invalid.");
	const inputLength = frameByteSize * frameCount;
	const scratchMemory = copyRgbaFramesToWasmScratch(
		wasmCore,
		frames,
		frameByteSize,
		frameCount,
	);
	if (!scratchMemory) return null;
	let delayCount = 0;
	if (typeof delays !== "number") {
		delayCount = delays.length;
		const delayPointer = wasmCore.quality_delay_scratch_reserve(
			inputLength,
			delayCount,
		);
		new Uint16Array(scratchMemory.buffer, delayPointer, delayCount).set(delays);
	}
	const outputLength =
		typeof delays === "number"
			? wasmCore.encode_rgba_quality_gif_constant_delay_scratch_from_input(
					inputLength,
					width,
					height,
					frameCount,
					delays,
					loop === null ? -1 : loop,
					alphaThreshold,
					independentFrames,
					smallest,
					options.mapping === "nearest",
				)
			: wasmCore.encode_rgba_quality_gif_scratch_from_input(
					inputLength,
					width,
					height,
					frameCount,
					delayCount,
					loop === null ? -1 : loop,
					alphaThreshold,
					independentFrames,
					smallest,
					options.mapping === "nearest",
				);
	if (outputLength === 0) throw new Error("Wasm quality encoding failed.");
	return new Uint8Array(
		scratchMemory.buffer,
		wasmCore.gif_output_scratch_ptr(),
		outputLength,
	).slice();
}

function encodeRgbaGifFramesGeneral(
	options: EncodeRgbaGifFramesOptions,
	independentFrames: boolean,
): Uint8Array {
	checkedDimensions(options.width, options.height);
	const width = options.width;
	const height = options.height;
	if (options.palette !== undefined) checkPalette(options.palette);

	const frameSize = width * height;
	const frameByteSize = frameSize * 4;
	const frameCount = getRgbaFrameCount(
		options.frames,
		frameByteSize,
		options.frameCount,
	);
	const delays = normalizeFrameDelays(options.delay, frameCount);
	const alphaThreshold = normalizeAlphaThreshold(options.alphaThreshold);
	const loop =
		options.loop === undefined || options.loop === null
			? null
			: checkedU16(options.loop, "Loop count invalid.");
	const backend = options.backend ?? "auto";
	const { nativeAddon, wasmCore } = resolveEncoderBackends(backend);
	const quantization = options.quantization ?? "quality";
	const paletteMode = options.paletteMode ?? "global";
	const delta = options.delta === true;
	if (paletteMode === "local" && options.palette !== undefined) {
		throw new Error(
			"Local palette mode cannot use a caller-supplied global palette.",
		);
	}
	if (paletteMode === "local" && delta) {
		throw new Error("Local palette mode does not support delta frames.");
	}
	const useAdvancedEncoder =
		paletteMode === "local" || quantization !== "exact";
	const encodedLoop = loop === null ? -1 : loop;
	const palette = paletteToUint32Array(options.palette ?? EMPTY_PALETTE);

	if (nativeAddon) {
		const rgbaFrames = flattenRgbaFrames(
			options.frames,
			frameByteSize,
			frameCount,
		);
		if (
			quantization === "quality" &&
			paletteMode === "global" &&
			options.palette === undefined
		) {
			return nativeAddon.encodeRgbaQuality(
				rgbaFrames,
				width,
				height,
				frameCount,
				delayArray(delays, frameCount),
				encodedLoop,
				alphaThreshold,
				independentFrames,
				options.mode !== "fastest",
			);
		}
		if (!useAdvancedEncoder && alphaThreshold === TRANSPARENT_ALPHA_THRESHOLD) {
			return nativeAddon.encodeRgbaFast(
				rgbaFrames,
				width,
				height,
				frameCount,
				palette,
				delayArray(delays, frameCount),
				encodedLoop,
				delta,
			);
		}
		if (backend === "native-addon") {
			throw new Error(
				"The native addon does not support the requested RGBA encoding mode.",
			);
		}
	}

	if (wasmCore) {
		if (useAdvancedEncoder) {
			return encodeRgbaAdvancedWithWasmScratch(
				wasmCore,
				options.frames,
				frameByteSize,
				width,
				height,
				frameCount,
				palette,
				delays,
				encodedLoop,
				delta,
				alphaThreshold,
				quantizationCode(quantization),
				paletteMode === "local" ? (options.mode === "smallest" ? 2 : 1) : 0,
			);
		}
		const rgbaFrames = flattenRgbaFrames(
			options.frames,
			frameByteSize,
			frameCount,
		);
		if (
			typeof delays === "number" &&
			alphaThreshold === TRANSPARENT_ALPHA_THRESHOLD
		) {
			const encode = delta
				? wasmCore.encode_rgba_literal_delta_gif
				: wasmCore.encode_rgba_literal_gif;
			return encode(
				rgbaFrames,
				width,
				height,
				frameCount,
				palette,
				delays,
				encodedLoop,
			);
		}
		const encode = delta
			? wasmCore.encode_rgba_literal_delta_gif_with_options
			: wasmCore.encode_rgba_literal_gif_with_options;
		return encode(
			rgbaFrames,
			width,
			height,
			frameCount,
			palette,
			delayArray(delays, frameCount),
			encodedLoop,
			alphaThreshold,
		);
	}

	if (paletteMode === "local" && options.mode === "smallest") {
		throw new Error('Local palettes in mode: "smallest" require WebAssembly.');
	}
	const rgbaFrames = flattenRgbaFrames(
		options.frames,
		frameByteSize,
		frameCount,
	);
	if (paletteMode === "local") {
		return encodeRgbaGifFramesLocalJavascript(
			rgbaFrames,
			width,
			height,
			frameCount,
			delays,
			loop,
			alphaThreshold,
			quantization,
		);
	}
	const {
		indexed,
		palette: indexedPalette,
		transparentIndex,
	} = indexRgbaFramesWithQuantizationJavascript(
		rgbaFrames,
		options.palette,
		alphaThreshold,
		quantization,
	);
	return encodeIndexedGifFramesJavascript(
		indexed,
		width,
		height,
		frameSize,
		frameCount,
		indexedPalette,
		delays,
		loop,
		delta,
		transparentIndex,
	);
}

export class GifWriter {
	private p = 0;
	private ended = false;

	private globalPalette: PaletteRGB | null;
	private background = 0;
	private globalColorCount = 0;
	private globalColorTableSizeBits = 0;
	private globalMinCodeSize = 0;
	private previousIndexedFrame: Uint8Array | Uint16Array | null = null;
	private hasFrame = false;
	private retainedBounds: PixelRect | null = null;
	private firstClear: {
		offset: number;
		end: number;
		area: PixelRect;
		transparent: number;
		indices: Uint8Array;
	} | null = null;

	constructor(
		private buf: GifBinary,
		public readonly width: number,
		public readonly height: number,
		gopts?: GifOptions,
	) {
		const go = gopts ?? {};
		this.globalPalette = go.palette === undefined ? null : go.palette;

		if (width <= 0 || height <= 0 || width > 65535 || height > 65535)
			throw new Error("Width/Height invalid.");

		this.buf[this.p++] = GIF.G;
		this.buf[this.p++] = GIF.I;
		this.buf[this.p++] = GIF.F;
		this.buf[this.p++] = GIF._8;
		this.buf[this.p++] = GIF._9;
		this.buf[this.p++] = GIF.A;

		let gpPow2Bits = 0;
		if (this.globalPalette !== null) {
			const n = checkPalette(this.globalPalette);
			this.globalColorCount = n;
			const pow = log2Pow2(n); // 1..8
			gpPow2Bits = (pow - 1) & 7; // 0..7 per spec
			this.globalColorTableSizeBits = gpPow2Bits;
			this.globalMinCodeSize = Math.max(2, pow);

			if (go.background !== undefined) {
				this.background = go.background | 0;
				if (this.background < 0 || this.background >= n)
					throw new Error("Background index out of range.");
			}
		}

		/* Logical Screen Descriptor */
		this.buf[this.p++] = width & 0xff;
		this.buf[this.p++] = (width >> 8) & 0xff;
		this.buf[this.p++] = height & 0xff;
		this.buf[this.p++] = (height >> 8) & 0xff;

		const gctFlag = this.globalPalette !== null ? 0x80 : 0x00;
		this.buf[this.p++] = gctFlag | gpPow2Bits;
		this.buf[this.p++] = this.background & 0xff; // background color index
		this.buf[this.p++] = 0; // pixel aspect ratio

		// Global Color Table
		if (this.globalPalette !== null) {
			for (let i = 0; i < this.globalColorCount; i++) {
				const rgb = (this.globalPalette[i] ?? 0) >>> 0;
				this.buf[this.p++] = (rgb >> 16) & 0xff;
				this.buf[this.p++] = (rgb >> 8) & 0xff;
				this.buf[this.p++] = rgb & 0xff;
			}
		}

		// Netscape loop count
		if (go.loop != null) {
			const lc = go.loop | 0;
			if (lc < 0 || lc > 65535) throw new Error("Loop count invalid.");
			this.p = writeNetscapeLoopCount(this.buf, this.p, lc);
			// A partial first frame can leave pixels from the previous loop.
			this.retainedBounds = { x: 0, y: 0, width, height };
		}
	}

	addFrame(
		x: number,
		y: number,
		w: number,
		h: number,
		indexedPixels: IndexedGifFrame,
		opts?: FrameOptions,
	): number {
		x |= 0;
		y |= 0;
		w |= 0;
		h |= 0;

		if (x < 0 || y < 0 || x > 65535 || y > 65535)
			throw new Error("x/y invalid.");
		if (w <= 0 || h <= 0 || w > 65535 || h > 65535)
			throw new Error("Width/Height invalid.");
		if (x + w > this.width || y + h > this.height)
			throw new RangeError("The image must fit inside the canvas.");
		if (indexedPixels.length < w * h)
			throw new Error("Not enough pixels for the frame size.");

		return this.writeFrame(
			x,
			y,
			createIndexedSourceRect(indexedPixels, 0, w, h, w),
			opts,
		);
	}

	addFrameDelta(indexedPixels: IndexedGifFrame, opts?: FrameOptions): number {
		if (indexedPixels.length < this.width * this.height) {
			throw new Error("Not enough pixels for the frame size.");
		}

		const transparent = opts?.transparent;
		let firstDescriptor = 0;
		// A streaming caller cannot inspect the next frame. Clear the visible
		// area after each transparent frame unless the caller specifies disposal.
		if (transparent != null && opts?.disposal === undefined) {
			// The last frame can keep pixels that the first clear must remove.
			if (!this.hasFrame && this.retainedBounds) {
				// The image follows an eight-byte control block. The writer
				// replaces the trailer if the caller already called end().
				firstDescriptor = this.p + 8 - Number(this.ended);
				this.retainedBounds = null;
			}
			opts = { ...opts, disposal: 2 };
		}
		if (opts?.palette !== undefined && opts.palette !== null) {
			return this.addFrame(0, 0, this.width, this.height, indexedPixels, opts);
		}

		const previous = this.previousIndexedFrame;
		let rect: PixelRect | null;
		let empty = false;
		if (transparent != null) {
			// Disposal 2 clears the entire image rectangle. Draw the pixels that
			// remain visible, including those outside the changed area.
			rect = opaqueBounds(
				indexedPixels,
				this.width,
				this.height,
				transparent,
				opts?.disposal === 2 ? null : previous,
			);
			if (opts?.disposal === 2) {
				empty = rect === null;
				rect = unionBounds(rect, this.retainedBounds);
			}
		} else if (previous && opts?.disposal !== 2) {
			rect = findChangedRect(previous, indexedPixels, this.width, this.height);
		} else {
			rect = { x: 0, y: 0, width: this.width, height: this.height };
		}
		// An unchanged frame still needs a graphic to carry its delay.
		const { x, y, width, height } = rect ?? { x: 0, y: 0, width: 1, height: 1 };
		const source = createIndexedSourceRect(
			indexedPixels,
			y * this.width + x,
			width,
			height,
			this.width,
		);
		const result = this.writeFrame(
			x,
			y,
			source,
			opts,
			empty && source.length >= 16,
		);
		if (
			firstDescriptor &&
			transparent != null &&
			(width < this.width || height < this.height)
		) {
			const indices = new Uint8Array(source.length);
			copyIndexedRows(indexedPixels, source, indices, 0, width);
			this.firstClear = {
				offset: firstDescriptor,
				end: result,
				area: { x, y, width, height },
				transparent,
				indices,
			};
		}
		return result;
	}

	private writeFrame(
		x: number,
		y: number,
		source: IndexedSourceRect,
		opts?: FrameOptions,
		empty = false,
	): number {
		if (this.ended) {
			this.p--;
			this.ended = false;
		} // un-end if user adds more frames

		const { width: w, height: h } = source;

		const o = opts ?? {};
		let usingLocal = true;
		let palette: PaletteRGB | null | undefined = o.palette;
		if (palette == null) {
			usingLocal = false;
			palette = this.globalPalette;
		}
		if (palette == null)
			throw new Error("Must supply either a local or global palette.");

		const numColors = usingLocal
			? checkPalette(palette)
			: this.globalColorCount;
		const palettePower = usingLocal ? log2Pow2(numColors) : 0;
		const colorTableSizeBits = usingLocal
			? (palettePower - 1) & 7
			: this.globalColorTableSizeBits;
		const minCodeSize = usingLocal
			? Math.max(2, palettePower)
			: this.globalMinCodeSize;

		const delay = (o.delay ?? 0) | 0;
		const disposal = (o.disposal ?? 0) | 0;
		if (disposal < 0 || disposal > 3) throw new Error("Disposal out of range.");

		let useTrans = false;
		let transparentIndex = 0;
		if (o.transparent !== undefined && o.transparent !== null) {
			useTrans = true;
			transparentIndex = (o.transparent as number) | 0;
			if (transparentIndex < 0 || transparentIndex >= numColors)
				throw new Error("Transparent color index out of range.");
		}

		// An opaque second image replaces every pixel before a later image
		// can see the old canvas. Restoring it would undo the replacement.
		if (
			this.firstClear &&
			this.p === this.firstClear.end &&
			w === this.width &&
			h === this.height &&
			disposal !== 3 &&
			(!useTrans ||
				(source.data[source.offset + source.length - 1] !== transparentIndex &&
					!source.data.includes(transparentIndex)))
		) {
			this.firstClear = null;
		}
		// Graphics Control Extension (only when needed)
		if (disposal !== 0 || useTrans || delay !== 0) {
			this.buf[this.p++] = GIF.EXT;
			this.buf[this.p++] = GIF.GCE;
			this.buf[this.p++] = 4; // block size
			this.buf[this.p++] = (disposal << 2) | (useTrans ? 1 : 0);
			this.buf[this.p++] = delay & 0xff;
			this.buf[this.p++] = (delay >> 8) & 0xff;
			this.buf[this.p++] = transparentIndex & 0xff;
			this.buf[this.p++] = 0; // terminator
		}

		// Image Descriptor
		this.buf[this.p++] = GIF.IMG;
		this.buf[this.p++] = x & 0xff;
		this.buf[this.p++] = (x >> 8) & 0xff;
		this.buf[this.p++] = y & 0xff;
		this.buf[this.p++] = (y >> 8) & 0xff;
		this.buf[this.p++] = w & 0xff;
		this.buf[this.p++] = (w >> 8) & 0xff;
		this.buf[this.p++] = h & 0xff;
		this.buf[this.p++] = (h >> 8) & 0xff;
		// local color table flag + size (no sort, non-interlaced)
		this.buf[this.p++] = usingLocal ? 0x80 | colorTableSizeBits : 0x00;

		if (usingLocal) {
			for (let i = 0; i < numColors; i++) {
				const rgb = (palette[i] ?? 0) >>> 0;
				this.buf[this.p++] = (rgb >> 16) & 0xff;
				this.buf[this.p++] = (rgb >> 8) & 0xff;
				this.buf[this.p++] = rgb & 0xff;
			}
		}

		// Use the palette width for short images. The byte-aligned writer
		// is faster for large images with small palettes.
		this.p = writeIndexedLzwCodeStream(
			this.buf,
			this.p,
			!empty && source.length < WASM_LZW_LOAD_INDEX_COUNT
				? minCodeSize
				: Math.max(7, minCodeSize),
			source,
			numColors,
			empty ? transparentIndex : null,
		);

		// A later clear must also erase pixels left by earlier frames. A
		// manual partial clear can leave pixels outside its rectangle.
		const kept = this.retainedBounds;
		if (disposal === 2) {
			if (
				kept &&
				x <= kept.x &&
				y <= kept.y &&
				x + w >= kept.x + kept.width &&
				y + h >= kept.y + kept.height
			) {
				this.retainedBounds = null;
			}
		} else if (
			disposal !== 3 &&
			(!kept || kept.width !== this.width || kept.height !== this.height)
		) {
			if (
				!useTrans ||
				w * h !== 1 ||
				source.data[source.offset] !== transparentIndex
			) {
				this.retainedBounds = unionBounds(kept, { x, y, width: w, height: h });
			}
		}

		this.hasFrame = true;
		// A temporary overlay disappears before the next frame.
		if (disposal === 3) return this.p;
		if (disposal === 2 || usingLocal) {
			if (
				(disposal === 2 && this.retainedBounds === null) ||
				(w === this.width && h === this.height)
			) {
				this.previousIndexedFrame = null;
			} else if (this.previousIndexedFrame) {
				// Unknown pixels never match an index from the global palette.
				if (
					this.globalColorCount === 256 &&
					this.previousIndexedFrame instanceof Uint8Array
				)
					this.previousIndexedFrame = new Uint16Array(
						this.previousIndexedFrame,
					);
				for (let j = 0; j < h; j++) {
					const start = (y + j) * this.width + x;
					this.previousIndexedFrame.fill(
						this.globalColorCount,
						start,
						start + w,
					);
				}
			}
		} else
			this.updatePreviousIndexedFrame(
				x,
				y,
				source,
				useTrans ? transparentIndex : null,
			);
		return this.p;
	}

	// In a loop, a manual frame can leave pixels outside the first
	// automatic clear. Extend it only when those pixels survive to the end.
	private finishLoop(kept: PixelRect): void {
		const first = this.firstClear!;
		const { x, y, width, height } = unionBounds(first.area, kept)!;
		if (width === first.area.width && height === first.area.height) return;
		// Keep the first rectangle intact. The extra pixels are transparent.
		const size = width * height;
		const initial = createIndexedSourceRect(
			first.indices,
			0,
			first.area.width,
			first.area.height,
			first.area.width,
		);
		// A wider code lets one dictionary describe a long transparent run.
		const bits =
			size >= 32 && initial.length * 3 < size
				? Math.max(7, this.globalMinCodeSize)
				: this.globalMinCodeSize;
		const clear = 1 << bits;
		// A full group has (clear - 2) data codes and one clear code.
		// A padding group covers 1 + 2 + ... + (clear - 2) pixels.
		// Allow one partial group for each row and each gap. In the
		// worst case each pixel needs a data code and a clear code.
		const codes = Math.min(
			2 * size + 1,
			initial.length +
				Math.ceil((2 * size) / (clear - 2)) +
				(initial.height + 1) * clear +
				1,
		);
		const bytes = Math.ceil((codes * (bits + 1)) / 8);
		const image = new Uint8Array(2 + bytes + Math.ceil(bytes / 255));
		const length = writeIndexedLzwCodeStream(
			image,
			0,
			bits,
			initial,
			this.globalColorCount,
			{
				next: (first.area.y - y) * width + first.area.x - x,
				stride: width,
				length: size,
				color: first.transparent,
			},
		);
		// The control block and the global palette stay in place.
		let p = first.offset + 1;
		// Each coordinate occupies two bytes. The packed flags use one.
		const end = p + 9 + length;
		const shift = end - first.end;
		if (this.buf instanceof Uint8Array && this.p + shift >= this.buf.length) {
			throw new RangeError("The output buffer is too small for the loop.");
		}
		for (const v of [x, y, width, height]) {
			this.buf[p++] = v & 255;
			this.buf[p++] = v >> 8;
		}
		p++; // Skip the packed image flags.
		// A shorter stream can move the following images to the left.
		if (this.buf instanceof Uint8Array) {
			this.buf.copyWithin(end, first.end, this.p);
			this.buf.set(image.subarray(0, length), p);
		} else {
			if (shift > 0) {
				for (let i = this.p - 1; i >= first.end; --i)
					this.buf[i + shift] = this.buf[i]!;
			}
			if (shift < 0) {
				for (let i = first.end; i < this.p; ++i)
					this.buf[i + shift] = this.buf[i]!;
			}
			for (let i = 0; i < length; i++) this.buf[p++] = image[i]!;
		}
		this.p += shift;

		first.end = end;
	}

	end(): number {
		if (!this.ended) {
			if (this.retainedBounds && this.firstClear)
				this.finishLoop(this.retainedBounds);
			this.buf[this.p++] = GIF.TRAILER;
			this.ended = true;
		}
		return this.p;
	}
	getOutputBuffer(): GifBinary {
		return this.buf;
	}
	setOutputBuffer(v: GifBinary): void {
		this.buf = v;
	}
	getOutputBufferPosition(): number {
		return this.p;
	}
	setOutputBufferPosition(v: number) {
		this.p = v | 0;
	}

	private updatePreviousIndexedFrame(
		x: number,
		y: number,
		source: IndexedSourceRect,
		transparentIndex: number | null,
	): void {
		const { width: w, height: h } = source;
		if (!this.previousIndexedFrame) {
			const partial =
				transparentIndex !== null ||
				x !== 0 ||
				y !== 0 ||
				w !== this.width ||
				h !== this.height;
			const n = this.width * this.height;
			this.previousIndexedFrame =
				partial && this.globalColorCount === 256
					? new Uint16Array(n)
					: new Uint8Array(n);
			if (partial) this.previousIndexedFrame.fill(this.globalColorCount);
		}
		const previous = this.previousIndexedFrame;
		if (transparentIndex === null && source.data instanceof Uint8Array) {
			copyIndexedRows(
				source.data,
				source,
				previous,
				y * this.width + x,
				this.width,
			);
			return;
		}

		for (let row = 0; row < h; row++) {
			let src = source.offset + row * source.stride;
			let dst = (y + row) * this.width + x;
			for (let col = 0; col < w; col++) {
				const index = source.data[src++]! | 0;
				if (transparentIndex === null || index !== transparentIndex) {
					previous[dst] = index;
				}
				dst++;
			}
		}
	}
}

function copyIndexedRows(
	data: IndexedGifFrame,
	rect: IndexedSourceRect,
	out: Uint8Array | Uint16Array,
	dst: number,
	stride: number,
) {
	const { width, height } = rect;
	let src = rect.offset;
	if (width === rect.stride && width === stride && data instanceof Uint8Array) {
		out.set(
			rect.length === data.length
				? data
				: data.subarray(src, src + rect.length),
			dst,
		);
		return;
	}
	for (let j = 0; j < height; j++, src += rect.stride, dst += stride) {
		if (width < 32 || !(data instanceof Uint8Array)) {
			for (let i = 0; i < width; i++) out[dst + i] = data[src + i]!;
		} else out.set(data.subarray(src, src + width), dst);
	}
}

function unionBounds(
	a: PixelRect | null,
	b: PixelRect | null,
): PixelRect | null {
	if (!a) return b;
	if (!b) return a;
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return {
		x,
		y,
		width: Math.max(a.x + a.width, b.x + b.width) - x,
		height: Math.max(a.y + a.height, b.y + b.height) - y,
	};
}

function opaqueBounds(
	frame: IndexedGifFrame,
	width: number,
	height: number,
	transparent: number,
	previous: Uint8Array | Uint16Array | null,
) {
	if (
		!previous &&
		frame[0] !== transparent &&
		frame[width * height - 1] !== transparent
	) {
		return { x: 0, y: 0, width, height };
	}
	const packed =
		frame instanceof Uint8Array && width >= 32
			? new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
			: null;
	const repeated = (transparent * 0x01010101) >>> 0;
	let top = height;
	let bottom = 0;
	let left = width;
	let right = 0;
	for (let y = 0; y < height; y++) {
		const row = y * width;
		let first = 0;
		if (packed)
			while (first + 4 <= width && packed.getUint32(row + first) === repeated)
				first += 4;
		while (
			first < width &&
			(frame[row + first] === transparent ||
				(previous && frame[row + first] === previous[row + first]))
		)
			first++;
		if (first === width) continue;
		let last = width - 1;
		if (packed)
			while (last - 3 > first && packed.getUint32(row + last - 3) === repeated)
				last -= 4;
		while (
			frame[row + last] === transparent ||
			(previous && frame[row + last] === previous[row + last])
		)
			last--;
		if (y < top) top = y;
		bottom = y;
		if (first < left) left = first;
		if (last > right) right = last;
	}
	if (top === height) return null;
	return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

// A transparent pixel leaves the canvas unchanged. Clear the preceding
// frame when a visible pixel disappears, including at the loop boundary.
function needsClear(
	frame: IndexedGifFrame,
	next: IndexedGifFrame,
	transparent: number,
): boolean {
	for (let i = 0; i < frame.length; i++) {
		if (next[i] === transparent && frame[i] !== transparent) return true;
	}
	return false;
}

function encodeIndexedGifFramesJavascript(
	frames: IndexedGifFrames,
	width: number,
	height: number,
	frameSize: number,
	frameCount: number,
	palette: PaletteRGB,
	delays: NormalizedFrameDelays,
	loop: number | null,
	delta: boolean,
	transparentIndex: number | null = null,
): Uint8Array {
	const colorCount = checkPalette(palette);
	const estimatedSize =
		13 + colorCount * 3 + 20 + frameCount * (frameSize * 2 + 32) + 1;
	const output = new Uint8Array(estimatedSize);
	// This path checks the transition from the last frame to the first one.
	// Write the loop extension here. The writer can then process one pass
	// without assuming that the previous loop left the entire canvas visible.
	const writer = new GifWriter(output, width, height, { palette });
	if (loop !== null) {
		writer.setOutputBufferPosition(
			writeNetscapeLoopCount(output, writer.getOutputBufferPosition(), loop),
		);
	}
	for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
		const frame = getIndexedFrame(frames, frameSize, frameIndex);
		let disposal = transparentIndex === null ? 0 : 2;
		if (delta && transparentIndex !== null) {
			const next = getIndexedFrame(
				frames,
				frameSize,
				(frameIndex + 1) % frameCount,
			);
			disposal = needsClear(frame, next, transparentIndex) ? 2 : 1;
		}
		const frameOptions = {
			delay: frameDelay(delays, frameIndex),
			disposal,
			...(transparentIndex === null ? {} : { transparent: transparentIndex }),
		};
		if (delta) {
			writer.addFrameDelta(frame, frameOptions);
		} else {
			writer.addFrame(0, 0, width, height, frame, frameOptions);
		}
	}
	return output.slice(0, writer.end());
}

function getIndexedFrameCount(
	frames: IndexedGifFrames,
	frameSize: number,
	frameCount: number | undefined,
): number {
	if (frames instanceof Uint8Array) {
		if (frameCount !== undefined) {
			const count = checkedFrameCount(frameCount);
			if (frames.length !== frameSize * count) {
				throw new Error(
					"Indexed frame stream length does not match dimensions.",
				);
			}
			return count;
		}
		if (frames.length === 0 || frames.length % frameSize !== 0) {
			throw new Error("Indexed frame stream length does not match dimensions.");
		}
		return frames.length / frameSize;
	}

	if (frameCount !== undefined && frameCount !== frames.length) {
		throw new Error("Frame count does not match frames length.");
	}
	if (frames.length === 0) {
		throw new Error("Frame count must be greater than zero.");
	}
	for (const frame of frames) {
		if (frame.length < frameSize) {
			throw new Error("Not enough pixels for the frame size.");
		}
	}
	return frames.length;
}

function flattenIndexedFrames(
	frames: IndexedGifFrames,
	frameSize: number,
	frameCount: number,
	colorCount: number,
	validateUint8Frames = true,
): Uint8Array {
	if (frames instanceof Uint8Array) {
		if (validateUint8Frames) {
			validateIndexedFramePixels(frames, colorCount);
		}
		return frames;
	}

	const flatFrames = new Uint8Array(frameSize * frameCount);
	for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
		const frame = frames[frameIndex]!;
		const dst = frameIndex * frameSize;
		if (frame instanceof Uint8Array) {
			if (validateUint8Frames) {
				validateIndexedFramePixels(frame.subarray(0, frameSize), colorCount);
			}
			flatFrames.set(frame.subarray(0, frameSize), dst);
			continue;
		}
		for (let i = 0; i < frameSize; i++) {
			const index = frame[i]! | 0;
			if (index >>> 0 >= colorCount) {
				throw new Error("Pixel index out of range.");
			}
			flatFrames[dst + i] = index;
		}
	}
	return flatFrames;
}

function flattenRgbaFrames(
	frames: RgbaGifFrames,
	frameByteSize: number,
	frameCount: number,
): Uint8Array {
	if (isRgbaFrame(frames)) {
		return asUint8Array(frames);
	}

	const flatFrames = new Uint8Array(frameByteSize * frameCount);
	copyFrames(flatFrames, frames, frameByteSize, frameCount);
	return flatFrames;
}

function validateIndexedFramePixels(
	frame: Uint8Array,
	colorCount: number,
): void {
	for (let i = 0; i < frame.length; i++) {
		if (frame[i]! >= colorCount) {
			throw new Error("Pixel index out of range.");
		}
	}
}

function getIndexedFrame(
	frames: IndexedGifFrames,
	frameSize: number,
	frameIndex: number,
): IndexedGifFrame {
	if (frames instanceof Uint8Array) {
		const start = frameIndex * frameSize;
		return frames.subarray(start, start + frameSize);
	}
	return frames[frameIndex]!;
}

function quantizationCode(quantization: GifQuantizationMode): number {
	switch (quantization) {
		case "exact":
			return 0;
		case "fast":
			return 1;
		case "quality":
			return 2;
	}
}

function encodeRgbaGifFramesLocalJavascript(
	rgba: Uint8Array,
	width: number,
	height: number,
	frameCount: number,
	delays: NormalizedFrameDelays,
	loop: number | null,
	alphaThreshold: number,
	quantization: GifQuantizationMode,
): Uint8Array {
	const frameSize = width * height;
	const frameByteSize = frameSize * 4;
	const estimatedSize = 13 + 20 + frameCount * (frameSize * 2 + 800) + 1;
	const output = new Uint8Array(estimatedSize);
	const writer = new GifWriter(output, width, height, {
		loop,
	});
	for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
		const start = frameIndex * frameByteSize;
		const frame = rgba.subarray(start, start + frameByteSize);
		const { indexed, palette, transparentIndex } =
			indexRgbaFramesWithQuantizationJavascript(
				frame,
				undefined,
				alphaThreshold,
				quantization,
			);
		writer.addFrame(0, 0, width, height, indexed, {
			palette,
			delay: frameDelay(delays, frameIndex),
			disposal: transparentIndex === null ? 3 : 2,
			...(transparentIndex === null ? {} : { transparent: transparentIndex }),
		});
	}
	return output.slice(0, writer.end());
}

function indexRgbaFramesWithQuantizationJavascript(
	rgba: Uint8Array,
	palette: PaletteRGB | undefined,
	alphaThreshold: number,
	quantization: GifQuantizationMode,
): {
	indexed: Uint8Array;
	palette: PaletteRGB;
	transparentIndex: number | null;
} {
	const hasTransparentPixels = rgbaHasTransparentPixels(rgba, alphaThreshold);
	if (palette !== undefined) {
		return indexRgbaFramesToPaletteJavascript(
			rgba,
			palette,
			hasTransparentPixels,
			alphaThreshold,
			quantization === "exact",
		);
	}

	const exact = tryIndexRgbaFramesExactJavascript(
		rgba,
		hasTransparentPixels,
		alphaThreshold,
		quantization === "exact",
	);
	if (exact) {
		return exact;
	}
	if (quantization === "exact") {
		throw new Error(
			"Exact GIF quantization requires at most 256 colors and binary alpha.",
		);
	}
	return quantization === "quality"
		? indexRgbaFramesMedianCutJavascript(
				rgba,
				hasTransparentPixels,
				alphaThreshold,
			)
		: indexRgbaFrames332Javascript(rgba, hasTransparentPixels, alphaThreshold);
}

function tryIndexRgbaFramesExactJavascript(
	rgba: Uint8Array,
	hasTransparentPixels: boolean,
	alphaThreshold: number,
	exactOnly: boolean,
): {
	indexed: Uint8Array;
	palette: PaletteRGB;
	transparentIndex: number | null;
} | null {
	const palette: number[] = [];
	const colorToIndex = new Map<number, number>();
	const indexed = new Uint8Array(rgba.length >> 2);

	if (!hasTransparentPixels) {
		let output = 0;
		for (let offset = 0; offset < rgba.length; offset += 4) {
			if (exactOnly && rgba[offset + 3] !== 255) {
				throw new Error(
					"Exact GIF quantization requires alpha values of exactly 0 or 255.",
				);
			}
			const color = rgbKey(rgba[offset]!, rgba[offset + 1]!, rgba[offset + 2]!);
			let index = colorToIndex.get(color);
			if (index === undefined) {
				if (palette.length === 256) {
					return null;
				}
				index = palette.length;
				colorToIndex.set(color, index);
				palette.push(color);
			}
			indexed[output++] = index;
		}
		return { indexed, palette, transparentIndex: null };
	}

	for (let offset = 0; offset < rgba.length; offset += 4) {
		if (exactOnly && rgba[offset + 3] !== 0 && rgba[offset + 3] !== 255) {
			throw new Error(
				"Exact GIF quantization requires alpha values of exactly 0 or 255.",
			);
		}
		if (rgba[offset + 3]! < alphaThreshold) {
			continue;
		}

		const color = rgbKey(rgba[offset]!, rgba[offset + 1]!, rgba[offset + 2]!);
		let index = colorToIndex.get(color);
		if (index === undefined) {
			if (palette.length === (hasTransparentPixels ? 255 : 256)) {
				return null;
			}
			index = palette.length;
			colorToIndex.set(color, index);
			palette.push(color);
		}
	}

	if (hasTransparentPixels && palette.length === 256) {
		return null;
	}

	const transparentIndex = hasTransparentPixels ? palette.length : null;
	if (transparentIndex !== null) {
		palette.push(0);
	}

	let output = 0;
	for (let offset = 0; offset < rgba.length; offset += 4) {
		if (rgba[offset + 3]! < alphaThreshold) {
			indexed[output++] = transparentIndex!;
			continue;
		}
		const color = rgbKey(rgba[offset]!, rgba[offset + 1]!, rgba[offset + 2]!);
		indexed[output++] = colorToIndex.get(color)!;
	}

	return { indexed, palette, transparentIndex };
}

function indexRgbaFramesToPaletteJavascript(
	rgba: Uint8Array,
	palette: PaletteRGB,
	hasTransparentPixels: boolean,
	alphaThreshold: number,
	exactOnly: boolean,
): {
	indexed: Uint8Array;
	palette: PaletteRGB;
	transparentIndex: number | null;
} {
	const exact = new Map<number, number>();
	for (let index = 0; index < palette.length; index++) {
		const color = (palette[index] ?? 0) & 0x00ff_ffff;
		if (!exact.has(color)) {
			exact.set(color, index);
		}
	}

	if (!hasTransparentPixels) {
		const indexed = new Uint8Array(rgba.length >> 2);
		let output = 0;
		for (let offset = 0; offset < rgba.length; offset += 4) {
			if (exactOnly && rgba[offset + 3] !== 255) {
				throw new Error(
					"Exact GIF quantization requires alpha values of exactly 0 or 255.",
				);
			}
			const r = rgba[offset]!;
			const g = rgba[offset + 1]!;
			const b = rgba[offset + 2]!;
			const color = rgbKey(r, g, b);
			const exactIndex = exact.get(color);
			if (exactOnly && exactIndex === undefined) {
				throw new Error(
					"Exact GIF quantization found an RGBA color outside the supplied palette.",
				);
			}
			indexed[output++] = exactIndex ?? nearestPaletteIndex(r, g, b, palette);
		}
		return { indexed, palette, transparentIndex: null };
	}

	// A short palette has a free slot. With a full palette, remember
	// the occupied indices while mapping each visible pixel once.
	const occupied = palette.length === 256 ? new Uint8Array(256) : null;
	const pending = occupied ? 0 : palette.length;
	const indexed = new Uint8Array(rgba.length >> 2);
	for (let pixel = 0; pixel < indexed.length; pixel++) {
		const offset = pixel * 4;
		const alpha = rgba[offset + 3]!;
		if (exactOnly && alpha !== 0 && alpha !== 255)
			throw new Error(
				"Exact GIF quantization requires alpha values of exactly 0 or 255.",
			);
		if (alpha < alphaThreshold) {
			indexed[pixel] = pending;
			continue;
		}
		const r = rgba[offset]!,
			g = rgba[offset + 1]!,
			b = rgba[offset + 2]!;
		const exactIndex = exact.get(rgbKey(r, g, b));
		if (exactOnly && exactIndex === undefined)
			throw new Error(
				"Exact GIF quantization found an RGBA color outside the supplied palette.",
			);
		const index = exactIndex ?? nearestPaletteIndex(r, g, b, palette);
		indexed[pixel] = index;
		if (occupied) occupied[index] = 1;
	}
	if (!occupied)
		return { indexed, palette: palette.concat(0), transparentIndex: pending };
	const transparentIndex = occupied.indexOf(0);
	if (transparentIndex < 0)
		throw new Error(
			"RGBA frames contain transparent pixels, but the palette has no unused transparent slot.",
		);
	if (transparentIndex !== pending) {
		// Only the alpha channel is needed to replace the temporary index.
		for (let pixel = 0; pixel < indexed.length; pixel++) {
			if (rgba[pixel * 4 + 3]! < alphaThreshold)
				indexed[pixel] = transparentIndex;
		}
	}
	return { indexed, palette, transparentIndex };
}

interface JavascriptQuantizedColor {
	histogramIndex: number;
	count: number;
	red: number;
	green: number;
	blue: number;
}

interface JavascriptQuantizedColorBox {
	colors: JavascriptQuantizedColor[];
	weight: number;
	redRange: number;
	greenRange: number;
	blueRange: number;
}

const QUALITY_HISTOGRAM_BITS = 5;
const QUALITY_HISTOGRAM_LENGTH = 1 << (QUALITY_HISTOGRAM_BITS * 3);

function qualityHistogramIndex(
	red: number,
	green: number,
	blue: number,
): number {
	return (
		((red >> (8 - QUALITY_HISTOGRAM_BITS)) << (QUALITY_HISTOGRAM_BITS * 2)) |
		((green >> (8 - QUALITY_HISTOGRAM_BITS)) << QUALITY_HISTOGRAM_BITS) |
		(blue >> (8 - QUALITY_HISTOGRAM_BITS))
	);
}

function createJavascriptColorBox(
	colors: JavascriptQuantizedColor[],
): JavascriptQuantizedColorBox {
	let weight = 0;
	let minRed = 255;
	let minGreen = 255;
	let minBlue = 255;
	let maxRed = 0;
	let maxGreen = 0;
	let maxBlue = 0;
	for (const color of colors) {
		weight += color.count;
		minRed = Math.min(minRed, color.red);
		minGreen = Math.min(minGreen, color.green);
		minBlue = Math.min(minBlue, color.blue);
		maxRed = Math.max(maxRed, color.red);
		maxGreen = Math.max(maxGreen, color.green);
		maxBlue = Math.max(maxBlue, color.blue);
	}
	return {
		colors,
		weight,
		redRange: colors.length === 0 ? 0 : maxRed - minRed,
		greenRange: colors.length === 0 ? 0 : maxGreen - minGreen,
		blueRange: colors.length === 0 ? 0 : maxBlue - minBlue,
	};
}

function splitJavascriptColorBox(
	colorBox: JavascriptQuantizedColorBox,
): [JavascriptQuantizedColorBox, JavascriptQuantizedColorBox] | null {
	if (colorBox.colors.length < 2) {
		return null;
	}
	const colors = colorBox.colors.slice();
	if (
		colorBox.redRange >= colorBox.greenRange &&
		colorBox.redRange >= colorBox.blueRange
	) {
		colors.sort((left, right) => left.red - right.red);
	} else if (colorBox.greenRange >= colorBox.blueRange) {
		colors.sort((left, right) => left.green - right.green);
	} else {
		colors.sort((left, right) => left.blue - right.blue);
	}
	const midpoint = Math.ceil(colorBox.weight / 2);
	let accumulated = 0;
	let splitIndex = 1;
	for (let index = 0; index < colors.length; index++) {
		accumulated += colors[index]!.count;
		if (accumulated >= midpoint) {
			splitIndex = Math.min(index + 1, colors.length - 1);
			break;
		}
	}
	return [
		createJavascriptColorBox(colors.slice(0, splitIndex)),
		createJavascriptColorBox(colors.slice(splitIndex)),
	];
}

function javascriptColorBoxRepresentative(
	colorBox: JavascriptQuantizedColorBox,
): number {
	let red = 0;
	let green = 0;
	let blue = 0;
	let count = 0;
	for (const color of colorBox.colors) {
		red += color.red * color.count;
		green += color.green * color.count;
		blue += color.blue * color.count;
		count += color.count;
	}
	if (count === 0) {
		return 0;
	}
	return (
		(Math.round(red / count) << 16) |
		(Math.round(green / count) << 8) |
		Math.round(blue / count)
	);
}

function indexRgbaFramesMedianCutJavascript(
	rgba: Uint8Array,
	hasTransparentPixels: boolean,
	alphaThreshold: number,
): {
	indexed: Uint8Array;
	palette: PaletteRGB;
	transparentIndex: number | null;
} {
	const counts = new Float64Array(QUALITY_HISTOGRAM_LENGTH);
	const redSums = new Float64Array(QUALITY_HISTOGRAM_LENGTH);
	const greenSums = new Float64Array(QUALITY_HISTOGRAM_LENGTH);
	const blueSums = new Float64Array(QUALITY_HISTOGRAM_LENGTH);
	for (let offset = 0; offset < rgba.length; offset += 4) {
		if (rgba[offset + 3]! < alphaThreshold) {
			continue;
		}
		const histogramIndex = qualityHistogramIndex(
			rgba[offset]!,
			rgba[offset + 1]!,
			rgba[offset + 2]!,
		);
		counts[histogramIndex]! += 1;
		redSums[histogramIndex]! += rgba[offset]!;
		greenSums[histogramIndex]! += rgba[offset + 1]!;
		blueSums[histogramIndex]! += rgba[offset + 2]!;
	}

	const colors: JavascriptQuantizedColor[] = [];
	for (
		let histogramIndex = 0;
		histogramIndex < QUALITY_HISTOGRAM_LENGTH;
		histogramIndex++
	) {
		const count = counts[histogramIndex]!;
		if (count === 0) {
			continue;
		}
		colors.push({
			histogramIndex,
			count,
			red: Math.round(redSums[histogramIndex]! / count),
			green: Math.round(greenSums[histogramIndex]! / count),
			blue: Math.round(blueSums[histogramIndex]! / count),
		});
	}

	const opaqueColorLimit = hasTransparentPixels ? 255 : 256;
	const boxes = colors.length === 0 ? [] : [createJavascriptColorBox(colors)];
	while (boxes.length < opaqueColorLimit) {
		let splitIndex = -1;
		let bestScore = -1;
		for (let index = 0; index < boxes.length; index++) {
			const colorBox = boxes[index]!;
			if (colorBox.colors.length < 2) {
				continue;
			}
			const range = Math.max(
				colorBox.redRange,
				colorBox.greenRange,
				colorBox.blueRange,
			);
			const score = colorBox.weight * range * range;
			if (score > bestScore) {
				bestScore = score;
				splitIndex = index;
			}
		}
		if (splitIndex < 0) {
			break;
		}
		const split = splitJavascriptColorBox(boxes[splitIndex]!);
		if (!split) {
			break;
		}
		boxes.splice(splitIndex, 1, split[0], split[1]);
	}
	boxes.sort(
		(left, right) =>
			javascriptColorBoxRepresentative(left) -
			javascriptColorBoxRepresentative(right),
	);

	const palette: number[] = [];
	const histogramToPalette = new Uint8Array(QUALITY_HISTOGRAM_LENGTH);
	for (let paletteIndex = 0; paletteIndex < boxes.length; paletteIndex++) {
		const colorBox = boxes[paletteIndex]!;
		palette.push(javascriptColorBoxRepresentative(colorBox));
		for (const color of colorBox.colors) {
			histogramToPalette[color.histogramIndex] = paletteIndex;
		}
	}
	const transparentIndex = hasTransparentPixels ? palette.length : null;
	if (transparentIndex !== null) {
		palette.push(0);
	}
	if (palette.length === 0) {
		palette.push(0);
	}

	const indexed = new Uint8Array(rgba.length >> 2);
	for (let offset = 0, output = 0; offset < rgba.length; offset += 4) {
		indexed[output++] =
			rgba[offset + 3]! < alphaThreshold
				? (transparentIndex ?? 0)
				: histogramToPalette[
						qualityHistogramIndex(
							rgba[offset]!,
							rgba[offset + 1]!,
							rgba[offset + 2]!,
						)
					]!;
	}
	return { indexed, palette, transparentIndex };
}

function indexRgbaFrames332Javascript(
	rgba: Uint8Array,
	hasTransparentPixels: boolean,
	alphaThreshold: number,
): {
	indexed: Uint8Array;
	palette: PaletteRGB;
	transparentIndex: number | null;
} {
	const indexed = new Uint8Array(rgba.length >> 2);
	let output = 0;
	if (hasTransparentPixels) {
		const transparentIndex = 255;
		for (let offset = 0; offset < rgba.length; offset += 4) {
			indexed[output++] =
				rgba[offset + 3]! < alphaThreshold
					? transparentIndex
					: Math.min(
							rgb332Index(rgba[offset]!, rgba[offset + 1]!, rgba[offset + 2]!),
							transparentIndex - 1,
						);
		}
		const palette = fixed332Palette();
		palette[transparentIndex] = 0;
		return { indexed, palette, transparentIndex };
	}

	for (let offset = 0; offset < rgba.length; offset += 4) {
		indexed[output++] = rgb332Index(
			rgba[offset]!,
			rgba[offset + 1]!,
			rgba[offset + 2]!,
		);
	}
	return { indexed, palette: fixed332Palette(), transparentIndex: null };
}

function rgbaHasTransparentPixels(
	rgba: Uint8Array,
	alphaThreshold: number,
): boolean {
	for (let offset = 3; offset < rgba.length; offset += 4) {
		if (rgba[offset]! < alphaThreshold) {
			return true;
		}
	}
	return false;
}

function rgbKey(r: number, g: number, b: number): number {
	return ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
}

function rgb332Index(r: number, g: number, b: number): number {
	return (r & 0xe0) | ((g >> 3) & 0x1c) | (b >> 6);
}

function fixed332Palette(): PaletteRGB {
	const palette = new Array<number>(256);
	for (let index = 0; index < 256; index++) {
		const r = ((((index >> 5) & 7) * 255 + 3) / 7) | 0;
		const g = ((((index >> 2) & 7) * 255 + 3) / 7) | 0;
		const b = (((index & 3) * 255 + 1) / 3) | 0;
		palette[index] = (r << 16) | (g << 8) | b;
	}
	return palette;
}

function nearestPaletteIndex(
	r: number,
	g: number,
	b: number,
	palette: PaletteRGB,
): number {
	let bestIndex = 0;
	let bestDistance = Number.MAX_SAFE_INTEGER;
	for (let index = 0; index < palette.length; index++) {
		const color = (palette[index] ?? 0) >>> 0;
		const dr = r - ((color >> 16) & 0xff);
		const dg = g - ((color >> 8) & 0xff);
		const db = b - (color & 0xff);
		const distance = dr * dr + dg * dg + db * db;
		if (distance < bestDistance) {
			bestDistance = distance;
			bestIndex = index;
			if (distance === 0) break;
		}
	}
	return bestIndex;
}

function paletteToUint32Array(palette: PaletteRGB): Uint32Array {
	if (palette.length === 0) {
		return EMPTY_PALETTE_UINT32;
	}
	const paletteData = new Uint32Array(palette.length);
	for (let i = 0; i < palette.length; i++) {
		paletteData[i] = (palette[i] ?? 0) >>> 0;
	}
	return paletteData;
}

type NormalizedFrameDelays = number | Uint16Array;

function normalizeFrameDelays(
	delay: GifFrameDelay | undefined,
	frameCount: number,
): NormalizedFrameDelays {
	if (delay === undefined) {
		return 0;
	}
	if (typeof delay === "number") {
		return checkedU16(delay, "Delay invalid.");
	}
	if (delay.length !== frameCount) {
		throw new Error("Delay count does not match frame count.");
	}
	const normalized = new Uint16Array(frameCount);
	for (let i = 0; i < frameCount; i++) {
		normalized[i] = checkedU16(delay[i] ?? 0, "Delay invalid.");
	}
	return normalized;
}

function delayArray(
	delays: NormalizedFrameDelays,
	frameCount: number,
): Uint16Array {
	if (delays instanceof Uint16Array) {
		return delays;
	}
	if (
		uniformDelayCacheValue !== delays ||
		uniformDelayCache.length < frameCount
	) {
		uniformDelayCache = new Uint16Array(frameCount);
		uniformDelayCache.fill(delays);
		uniformDelayCacheValue = delays;
	}
	return uniformDelayCache.subarray(0, frameCount);
}

function frameDelay(delays: NormalizedFrameDelays, frameIndex: number): number {
	return delays instanceof Uint16Array ? delays[frameIndex]! : delays;
}

function normalizeAlphaThreshold(alphaThreshold: number | undefined): number {
	return checkedU8(
		alphaThreshold ?? TRANSPARENT_ALPHA_THRESHOLD,
		"Alpha threshold invalid.",
	);
}

function createIndexedSourceRect(
	data: IndexedGifFrame,
	offset: number,
	width: number,
	height: number,
	stride: number,
): IndexedSourceRect {
	offset |= 0;
	width |= 0;
	height |= 0;
	stride |= 0;

	if (offset < 0 || width <= 0 || height <= 0 || stride < width) {
		throw new Error("Not enough pixels for the frame size.");
	}
	const lastPixelEnd = offset + (height - 1) * stride + width;
	if (lastPixelEnd > data.length) {
		throw new Error("Not enough pixels for the frame size.");
	}
	return {
		data,
		offset,
		width,
		height,
		stride,
		length: width * height,
	};
}

/* ===== Encoder internals: literal LZW bit packer ===== */

/** Emit a fixed-width GIF LZW stream without a dictionary lookup. */
function writeIndexedLzwCodeStream(
	buf: GifBinary,
	p0: number,
	minCodeSize: number,
	indexStream: IndexedSourceRect,
	colorCount: number,
	fill: number | TransparentPadding | null,
): number {
	// A single color index needs one clear, one literal and one end code.
	if (indexStream.length === 1 && fill === null) {
		const pixel = indexStream.data[indexStream.offset] ?? -1;
		if (pixel >>> 0 !== pixel || pixel >= colorCount)
			throw new Error("Pixel index out of range.");
		const bits = Math.max(2, 32 - Math.clz32(pixel));
		const codeSize = bits + 1;
		const clear = 1 << bits;
		const codes = clear | (pixel << codeSize) | ((clear + 1) << (codeSize * 2));
		const len = (3 * codeSize + 7) >>> 3;
		buf[p0] = bits;
		buf[p0 + 1] = len;
		buf[p0 + 2] = codes & 255;
		buf[p0 + 3] = (codes >>> 8) & 255;
		if (len >= 3) buf[p0 + 4] = (codes >>> 16) & 255;
		if (len === 4) buf[p0 + 5] = (codes >>> 24) & 255;
		buf[p0 + 2 + len] = 0;
		return p0 + 3 + len;
	}
	const wasmEncoded =
		fill !== null
			? null
			: tryEncodeIndexedLzwWithWasm(minCodeSize, indexStream, colorCount);
	if (wasmEncoded) {
		if (buf instanceof Uint8Array) {
			buf.set(wasmEncoded, p0);
			return p0 + wasmEncoded.length;
		}
		if (Array.isArray(buf)) {
			buf.length = p0 + wasmEncoded.length;
		}
		for (let i = 0; i < wasmEncoded.length; i++) {
			buf[p0 + i] = wasmEncoded[i]!;
		}
		return p0 + wasmEncoded.length;
	}

	const n =
		fill !== null && typeof fill !== "number"
			? fill.length
			: indexStream.length;
	const codeSize = minCodeSize + 1;
	const clear = 1 << minCodeSize;
	const eoi = clear + 1;
	const literalsPerClear = clear - 2;
	let p = p0;
	buf[p++] = minCodeSize & 0xff;
	let subLenPos = p++; // reserve length

	let bits = 0 >>> 0;
	let bitCount = 0;

	// Verify the entire run before replacing a solid image with one color.
	if (
		fill === null &&
		minCodeSize >= 7 &&
		n >= 16 &&
		indexStream.width === indexStream.stride
	) {
		const { data, offset } = indexStream;
		const c = data[offset]!;
		const stop = offset + n;
		if (
			c === data[stop - 1] &&
			c === data[offset + (n >>> 1)] &&
			c >>> 0 < colorCount
		) {
			let at = offset + 1;
			while (at < stop && data[at] === c) at++;
			if (at === stop) fill = c;
		}
	}
	const { data, offset, width, stride } = indexStream;
	let index = offset;
	const skip = stride - width;
	let rowLeft = skip ? width : n;
	let left = n;
	let code: number;
	// Each group starts with a clear code. End the group before the decoder
	// needs a wider code. The last group contains only the end code.
	do {
		let count = literalsPerClear;
		code = left ? clear : eoi;
		for (;;) {
			bits |= code << bitCount;
			bitCount += codeSize;
			// A code adds at most nine bits. Either byte can end a sub-block.
			if (bitCount >= 8) {
				buf[p++] = bits & 0xff;
				bits >>>= 8;
				bitCount -= 8;
				if (p - subLenPos === 256) {
					buf[subLenPos] = 255;
					subLenPos = p++;
				}
				if (bitCount >= 8) {
					buf[p++] = bits & 0xff;
					bits >>>= 8;
					bitCount -= 8;
					if (p - subLenPos === 256) {
						buf[subLenPos] = 255;
						subLenPos = p++;
					}
				}
			}
			if (!left || count === 0) break;
			if (fill === null) {
				code = data[index++]! | 0;
				if (code >>> 0 >= colorCount) {
					throw new Error("Pixel index out of range.");
				}
				if (--rowLeft === 0) {
					rowLeft = width;
					index += skip;
				}
				left--;
			} else if (typeof fill !== "number") {
				// Start a new dictionary at each transition from padding to
				// image data. Literal codes in the image keep their original order.
				const at = n - left;
				if (at < fill.next) {
					const size = Math.min(literalsPerClear - count + 1, fill.next - at);
					code = size === 1 ? fill.color : clear + size;
					left -= size;
					if (at + size === fill.next) count = 1; // Clear before the first literal.
				} else {
					code = data[index++]!;
					left--;
					if (at + 1 === fill.next + width) {
						fill.next =
							index === indexStream.length ? n : fill.next + fill.stride;
						count = 1;
					}
				}
			} else {
				// Each new phrase repeats one more pixel of the same color.
				const size = Math.min(literalsPerClear - count + 1, left);
				code = size === 1 ? fill : clear + size;
				left -= size;
			}
			count--;
		}
	} while (code !== eoi);
	// An empty sub-block is already the terminator.
	if (bitCount > 0) buf[p++] = bits & 0xff;
	const length = p - subLenPos - 1;
	buf[subLenPos] = length;
	if (length) buf[p++] = 0;
	return p;
}

function encodeRgbaAdvancedWithWasmScratch(
	wasmCore: WasmEncodeCoreModule,
	frames: RgbaGifFrames,
	frameByteSize: number,
	width: number,
	height: number,
	frameCount: number,
	palette: Uint32Array,
	delays: NormalizedFrameDelays,
	loop: number,
	deltas: boolean,
	alphaThreshold: number,
	quantization: number,
	paletteMode: number,
): Uint8Array {
	const wasmMemory = copyRgbaFramesToWasmScratch(
		wasmCore,
		frames,
		frameByteSize,
		frameCount,
	);
	if (!wasmMemory) {
		throw new Error("WebAssembly encoder memory is unavailable.");
	}
	const getDelayArray = () => delayArray(delays, frameCount);
	const inputLength = frameByteSize * frameCount;
	const outputLength = wasmCore.encode_rgba_gif_advanced_scratch_from_input(
		inputLength,
		width,
		height,
		frameCount,
		palette,
		getDelayArray(),
		loop,
		deltas,
		alphaThreshold,
		quantization,
		paletteMode,
	);
	return new Uint8Array(
		wasmMemory.buffer,
		wasmCore.gif_output_scratch_ptr(),
		outputLength,
	).slice();
}

function tryEncodeIndexedLzwWithWasm(
	minCodeSize: number,
	indexStream: IndexedSourceRect,
	colorCount: number,
): Uint8Array | null {
	// Use Wasm for small images only when its memory is ready.
	const minimum = lzwScratchMemoryModule
		? WASM_LZW_MIN_INDEX_COUNT
		: WASM_LZW_LOAD_INDEX_COUNT;
	if (indexStream.length < minimum) return null;
	const { data } = indexStream;
	if (!(data instanceof Uint8Array)) return null;
	const wasmCore = getWasmEncodeCoreModule();
	if (!wasmCore) return null;
	bindEncoderMemory(wasmCore);
	const scratchMemory = lzwScratchMemory;
	if (!scratchMemory) return null;

	if (lzwInputScratchCapacity < indexStream.length) {
		lzwInputScratchPointer = wasmCore.indexed_lzw_input_scratch_reserve(
			indexStream.length,
		);
		lzwInputScratchCapacity = indexStream.length;
	}
	const input = new Uint8Array(
		scratchMemory.buffer,
		lzwInputScratchPointer,
		indexStream.length,
	);
	copyIndexedRows(data, indexStream, input, 0, indexStream.width);
	const length = wasmCore.encode_indexed_lzw_scratch_from_input(
		indexStream.length,
		minCodeSize,
		colorCount,
	);
	return new Uint8Array(
		scratchMemory.buffer,
		wasmCore.indexed_lzw_scratch_ptr(),
		length,
	);
}

function encodeIndexedGifWithWasmScratch(
	wasmCore: WasmEncodeCoreModule,
	indexStream: Uint8Array,
	width: number,
	height: number,
	frameCount: number,
	palette: Uint32Array,
	delay: number,
	loopCount: number,
): Uint8Array {
	bindEncoderMemory(wasmCore);
	const scratchMemory = lzwScratchMemory;
	if (!scratchMemory) {
		throw new Error("WebAssembly encoder memory is unavailable.");
	}
	if (lzwInputScratchCapacity < indexStream.length) {
		lzwInputScratchPointer = wasmCore.indexed_lzw_input_scratch_reserve(
			indexStream.length,
		);
		lzwInputScratchCapacity = indexStream.length;
	}
	new Uint8Array(
		scratchMemory.buffer,
		lzwInputScratchPointer,
		indexStream.length,
	).set(indexStream);
	const outputLength = wasmCore.encode_indexed_literal_gif_scratch_from_input(
		indexStream.length,
		width,
		height,
		frameCount,
		palette,
		delay,
		loopCount,
	);
	return new Uint8Array(
		scratchMemory.buffer,
		wasmCore.gif_output_scratch_ptr(),
		outputLength,
	).slice();
}

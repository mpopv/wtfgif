import { createRequire } from "node:module";
import sharp from "sharp";
import * as wtfgif from "../../dist/index.mjs";
import {
	ALPHA_THRESHOLD,
	compressionProbes,
	loadBenchmarkCorpus,
	sha256,
} from "../bench/lib/corpus.mjs";
import {
	decodeCompositedGif,
	validateAndMeasure,
} from "../bench/lib/metrics.mjs";

const require = createRequire(import.meta.url);
const scalarWasm = require("../../crates/wtfgif-core/pkg/wtfgif_core.js");
const simdWasm = require("../../crates/wtfgif-core/pkg-simd/wtfgif_core.js");
const forbiddenExports = [
	"encode_indexed_lzw",
	"encode_indexed_gif",
	"encode_indexed_delta_gif",
	"encode_rgba_gif",
];

function encode(value, options) {
	return wtfgif.encodeRgbaGifFrames({
		...options,
		alphaThreshold: ALPHA_THRESHOLD,
		delay: value.delay,
		delta: value.delta,
		frameCount: value.frameCount,
		frames: value.rgba,
		height: value.height,
		loop: 0,
		width: value.width,
	});
}

function assertBytesEqual(actual, expected, label) {
	if (actual.length !== expected.length) {
		throw new Error(
			`${label}: byte lengths differ (${actual.length} versus ${expected.length})`,
		);
	}
	for (let index = 0; index < actual.length; index += 1) {
		if (actual[index] !== expected[index]) {
			throw new Error(
				`${label}: byte ${index} differs (${actual[index]} versus ${expected[index]})`,
			);
		}
	}
}

async function validateSharp(bytes, value, expectedPixels) {
	const image = sharp(bytes, { animated: true, pages: -1 });
	const metadata = await image.metadata();
	const { data, info } = await image
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	if (
		info.width !== value.width ||
		info.pageHeight !== value.height ||
		info.pages !== value.frameCount
	) {
		throw new Error(
			`${value.id}: Sharp/libvips decoded the wrong animation shape`,
		);
	}
	if (metadata.delay?.length !== value.frameCount) {
		throw new Error(`${value.id}: Sharp/libvips decoded the wrong delay count`);
	}
	for (let frame = 0; frame < value.frameCount; frame += 1) {
		const expectedDelay =
			(typeof value.delay === "number" ? value.delay : value.delay[frame]) * 10;
		if (metadata.delay[frame] !== expectedDelay) {
			throw new Error(
				`${value.id}: Sharp/libvips decoded delay ${metadata.delay[frame]}ms instead of ${expectedDelay}ms`,
			);
		}
	}
	assertBytesEqual(
		data,
		expectedPixels,
		`${value.id} Sharp/libvips versus omggif compositing`,
	);
}

async function checkBrightImage(variant) {
	// The white channel sum fits in 32 bits. Adding half the pixel count
	// to round the average would overflow a 32-bit integer.
	const width = 4096;
	const height = 4111;
	const frames = new Uint8Array(width * height * 4).fill(255);
	// These 512 colors force quantization. They share a cell with mean 4.
	for (let i = 0; i < 512; i++) {
		frames.set([i & 7, (i >> 3) & 7, i >> 6, 255], i * 4);
	}
	const bytes = wtfgif.encodeRgbaGifFrames({
		width,
		height,
		frames,
		mode: "fastest",
	});
	const pixels = await sharp(bytes).ensureAlpha().raw().toBuffer();
	for (let i = 0; i < 512; i++) frames.fill(4, i * 4, i * 4 + 3);
	assertBytesEqual(pixels, frames, `${variant} bright image`);
}

for (const module of [scalarWasm, simdWasm]) {
	for (const name of forbiddenExports) {
		if (name in module)
			throw new Error(`obsolete dictionary encoder export remains: ${name}`);
	}
}

const corpus = [...loadBenchmarkCorpus(), ...compressionProbes()];
const settings = [
	["global", {}],
	["nearest", { mapping: "nearest" }],
	["local", { paletteMode: "local" }],
];
const encodedByVariant = new Map();
for (const [variant, module] of [
	["scalar", scalarWasm],
	["simd", simdWasm],
]) {
	wtfgif.setWasmCoreModule(module);
	for (const value of corpus) {
		for (const [name, options] of settings) {
			const label = `${value.id}/${name}`;
			const bytes = encode(value, { ...options, mode: "smallest" });
			const fast = encode(value, { ...options, mode: "fastest" });
			if (bytes.length > fast.length)
				throw new Error(`${label} exceeded fastest mode size`);
			const decoded = decodeCompositedGif(bytes);
			assertBytesEqual(
				decoded.pixels,
				decodeCompositedGif(fast).pixels,
				`${label} compression modes`,
			);
			for (const [mode, gif] of [
				["smallest", bytes],
				["fastest", fast],
			]) {
				const key = `${label}/${mode}`;
				validateAndMeasure(gif, value, ALPHA_THRESHOLD);
				await validateSharp(gif, value, decoded.pixels);
				if (variant === "scalar") encodedByVariant.set(key, gif);
				else
					assertBytesEqual(
						gif,
						encodedByVariant.get(key),
						`${key} SIMD versus scalar output`,
					);
			}
		}
	}
	await checkBrightImage(variant);
}

console.log(
	`Independent decoder conformance passed: ${corpus.length} fixtures x ${settings.length} settings x 2 modes x scalar/SIMD through omggif and Sharp/libvips (${sha256(Buffer.concat([...encodedByVariant.values()].map((bytes) => Buffer.from(bytes)))).slice(0, 16)})`,
);

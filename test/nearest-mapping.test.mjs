import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "vitest";
import { validateAndMeasure } from "../scripts/bench/lib/metrics.mjs";
import {
	encodeRgbaGifFrames as encodeQuality,
	initializeWasmGlobally as initializeQuality,
} from "../src/encode";
import {
	encodeRgbaGifFrames as encodeGeneral,
	initializeWasmGlobally as initializeGeneral,
} from "../src/index";

const rgba = readFileSync(
	new URL("./rgba/makeemoji-128x128x8.rgba", import.meta.url),
);
const base = {
	width: 128,
	height: 128,
	frames: rgba,
	loop: 7,
	alphaThreshold: 179,
};
const pixel = { width: 1, height: 1, frames: Uint8Array.of(255, 0, 0, 0) };

beforeAll(async () => {
	await Promise.all([initializeQuality(), initializeGeneral()]);
});

describe.each([
	["wtfgif/encode", encodeQuality],
	["wtfgif", encodeGeneral],
])("%s palette mapping", (_name, encode) => {
	test.each([
		{ mode: "smallest", delay: 10 },
		{ mode: "fastest", delay: [1, 2, 3, 4, 5, 6, 7, 8] },
	])(
		"improves MakeEmoji with the same palette in $mode mode",
		({ mode, delay }) => {
			const options = { ...base, mode, delay };
			const cell = encode(options);
			const nearest = encode({ ...options, mapping: "nearest" });
			expect(
				Buffer.compare(cell, encode({ ...options, mapping: "cell" })),
			).toBe(0);
			const paletteEnd = 13 + (2 << (cell[10] & 7)) * 3;
			expect(nearest.subarray(0, paletteEnd)).toEqual(
				cell.subarray(0, paletteEnd),
			);
			const fixture = { ...options, frameCount: 8, rgba };
			const metrics = validateAndMeasure(nearest, fixture, base.alphaThreshold);
			const baseline = validateAndMeasure(cell, fixture, base.alphaThreshold);
			expect(metrics.psnrDb).toBeGreaterThan(baseline.psnrDb + 0.5);
			expect(metrics.ssim).toBeGreaterThan(baseline.ssim);
		},
	);

	test.each([0, 128])(
		"leaves exact palettes unchanged at threshold %d",
		(alphaThreshold) => {
			const options = { ...pixel, alphaThreshold };
			expect(encode({ ...options, mapping: "nearest" })).toEqual(
				encode(options),
			);
		},
	);

	test.each(["invalid", null, 0, false])(
		"rejects invalid mapping %j",
		(mapping) => {
			expect(() => encode({ ...pixel, mapping })).toThrow(/Mapping must be/);
		},
	);
});

test.each([
	{ backend: "javascript" },
	{ backend: "native-addon" },
	{ quantization: "fast" },
	{ quantization: "exact" },
	{ paletteMode: "local" },
	{ palette: [0, 0xffffff] },
])("rejects incompatible settings %j", (settings) => {
	for (const mapping of ["nearest", "cell"]) {
		expect(() => encodeGeneral({ ...pixel, ...settings, mapping })).toThrow(
			/Mapping requires/,
		);
	}
});

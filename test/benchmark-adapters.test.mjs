import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { implementations } from "../scripts/bench/lib/adapters.mjs";
import { ALPHA_THRESHOLD } from "../scripts/bench/lib/corpus.mjs";
import { decodeCompositedGif } from "../scripts/bench/lib/metrics.mjs";

test("RGBQuant samples each frame as a two-dimensional image", async () => {
	// Each color occurs once per row and repeats in the rows below it.
	// A single row of pixels hides all repeats from the 64×64 histogram.
	const width = 64;
	const height = 64;
	const frameCount = 2;
	const rgba = new Uint8Array(width * height * frameCount * 4);
	for (let i = 0; i < rgba.length / 4; i++) {
		const gray = (i % width) + 64 * Math.floor(i / (width * height));
		rgba.set([gray, gray, gray, 255], i * 4);
	}
	const adapter = implementations["image-q-rgbquant+omggif"];
	await adapter.initialize();
	const gif = adapter.encode(
		{ width, height, frameCount, rgba, delay: [5, 9] },
		ALPHA_THRESHOLD,
	);
	const decoded = decodeCompositedGif(gif);
	expect(decoded.pixels).toStrictEqual(rgba);
	expect([...decoded.delays]).toEqual([5, 9]);
});

test.each(["gifencoder", "gif-encoder-2"])(
	"%s receives zero alpha for transparent pixels",
	async (name) => {
		const rgba = readFileSync(
			new URL("./rgba/makeemoji-128x128x8.rgba", import.meta.url),
		);
		const adapter = implementations[name];
		await adapter.initialize();
		const gif = adapter.encode(
			{ width: 128, height: 128, frameCount: 8, rgba, delay: 10 },
			ALPHA_THRESHOLD,
		);
		const { pixels } = decodeCompositedGif(gif);
		let missed = 0;
		for (let i = 3; i < rgba.length; i += 4) {
			if (rgba[i] < ALPHA_THRESHOLD && pixels[i] !== 0) missed++;
		}
		expect(missed).toBe(0);
	},
);

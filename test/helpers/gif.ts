import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GifReader } from "omggif";
import { expect } from "vitest";

export const gifDirectory = join(__dirname, "..", "gifs");

export const gifFixtures = readdirSync(gifDirectory).filter((file) =>
	file.endsWith(".gif"),
);

export function readGifFixture(file: string): Uint8Array {
	return readFileSync(join(gifDirectory, file));
}

export function expectGifSemanticsEqual(
	actualGif: Uint8Array,
	expectedGif: Uint8Array,
): void {
	const actual = new GifReader(actualGif);
	const expected = new GifReader(expectedGif);
	expect(actual.width).toBe(expected.width);
	expect(actual.height).toBe(expected.height);
	expect(actual.numFrames()).toBe(expected.numFrames());
	expect(actual.loopCount()).toBe(expected.loopCount());

	const actualPixels = new Uint8Array(actual.width * actual.height * 4);
	const expectedPixels = new Uint8Array(expected.width * expected.height * 4);
	for (let frame = 0; frame < actual.numFrames(); frame += 1) {
		const actualInfo = actual.frameInfo(frame);
		const expectedInfo = expected.frameInfo(frame);
		for (const field of [
			"x",
			"y",
			"width",
			"height",
			"transparent_index",
			"interlaced",
			"delay",
			"disposal",
		] as const) {
			expect(actualInfo[field]).toBe(expectedInfo[field]);
		}
		actual.decodeAndBlitFrameRGBA(frame, actualPixels);
		expected.decodeAndBlitFrameRGBA(frame, expectedPixels);
		expect(actualPixels).toStrictEqual(expectedPixels);
	}
}

/** Composite every frame the way browsers do, honoring disposal. */
export function compositeFrames(gif: Uint8Array): Uint8Array[] {
	const reader = new GifReader(gif);
	const canvas = new Uint8Array(reader.width * reader.height * 4);
	const frames: Uint8Array[] = [];
	let restore: Uint8Array | null = null;
	let previous: ReturnType<GifReader["frameInfo"]> | null = null;
	for (let frame = 0; frame < reader.numFrames(); frame += 1) {
		if (previous?.disposal === 2) {
			for (let y = previous.y; y < previous.y + previous.height; y += 1) {
				const start = (y * reader.width + previous.x) * 4;
				canvas.fill(0, start, start + previous.width * 4);
			}
		} else if (previous?.disposal === 3 && restore) {
			canvas.set(restore);
		}
		const info = reader.frameInfo(frame);
		restore = info.disposal === 3 ? canvas.slice() : null;
		reader.decodeAndBlitFrameRGBA(frame, canvas);
		frames.push(canvas.slice());
		previous = info;
	}
	return frames;
}

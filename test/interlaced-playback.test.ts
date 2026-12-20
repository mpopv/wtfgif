import { GifWriter } from "omggif";
import { expect, test } from "vitest";
import {
	compileGif,
	decodeGifFramesRgba,
	GifReader,
	initializeWasmGlobally,
	reencodeGifPixelPerfect,
} from "../src/index";

// Store one red intensity per row. GIF interlace order for eight rows is
// 0, 4, 2, 6, 1, 3, 5, 7. Shorter images omit the rows outside the canvas.
function interlacedGif(height: number): Uint8Array {
	const output = new Uint8Array(256);
	const palette = Array.from({ length: 8 }, (_, i) => (i + 1) << 16);
	const writer = new GifWriter(output, 1, height, { palette, loop: 3 });
	const rows = [0, 4, 2, 6, 1, 3, 5, 7].filter((row) => row < height);
	writer.addFrame(0, 0, 1, height, rows);
	const gif = output.slice(0, writer.end());
	const reader = new GifReader(gif);
	const descriptorFlags = reader.frameInfo(0).data_offset - 1;
	gif[descriptorFlags] = gif[descriptorFlags]! | 0x40;
	reader.dispose();
	return gif;
}

test.each([1, 2, 3, 4, 5, 8])(
	"draws interlaced frames with %i rows in display order",
	(height) => {
		const reader = new GifReader(interlacedGif(height));
		const rgba = new Uint8Array(height * 4);
		const bgra = new Uint8Array(height * 4);
		reader.decodeAndBlitFrameRGBA(0, rgba);
		reader.decodeAndBlitFrameBGRA(0, bgra);
		for (let row = 0; row < height; row++) {
			const offset = row * 4;
			expect([...rgba.subarray(offset, offset + 4)]).toEqual([
				row + 1,
				0,
				0,
				255,
			]);
			expect([...bgra.subarray(offset, offset + 4)]).toEqual([
				0,
				0,
				row + 1,
				255,
			]);
		}
		reader.dispose();
	},
);

test("decodes opaque interlaced frames in display order for all playback modes", async () => {
	await initializeWasmGlobally();
	const gif = interlacedGif(8);
	const reader = new GifReader(gif);
	const expected = Uint8Array.from(
		Array.from({ length: 8 }, (_, row) => [row + 1, 0, 0, 255]).flat(),
	);
	expect(decodeGifFramesRgba(gif).pixels).toEqual(expected);
	for (const backend of ["javascript", "wasm"] as const) {
		for (const deltas of [false, true]) {
			const prepared = reader.preparePlayback({ backend, deltas });
			expect(prepared.getFrameBytes(0)).toEqual(expected);
			prepared.dispose();
		}
	}
	reader.dispose();
});

test("preserves ANIMEXTS1.0 loop counts across edits and reencoding", async () => {
	await initializeWasmGlobally();
	const gif = interlacedGif(8);
	const id = Buffer.from(gif).indexOf("NETSCAPE2.0");
	expect(id).toBeGreaterThan(0);
	gif.set(Buffer.from("ANIMEXTS1.0"), id);
	const edited = compileGif(gif).withLoop(7).toUint8Array();
	const reader = new GifReader(edited);
	expect(reader.loopCount()).toBe(7);
	expect(compileGif(reencodeGifPixelPerfect(edited)).loopCount).toBe(7);
	reader.dispose();
});

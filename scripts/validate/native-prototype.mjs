import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { GifReader } from "omggif";
import sharp from "sharp";

const require = createRequire(import.meta.url);
const native = require("../../native/build/wtfgif_native.node");
const frames = Buffer.alloc(4 * 4 * 3);
const delays = Uint16Array.of(10, 11, 15);
for (const pixel of [1, 6, 10]) frames.set([255, 0, 0, 255], pixel * 4);

async function checkAnimation(bytes) {
	const decoded = await sharp(bytes, { animated: true })
		.ensureAlpha()
		.raw()
		.toBuffer();
	assert.deepEqual(decoded, frames);
}

for (const independent of [false, true]) {
	for (const smallest of [false, true]) {
		const bytes = native.encodeRgbaQuality(
			frames,
			4,
			1,
			3,
			delays,
			0,
			128,
			independent,
			smallest,
		);
		await checkAnimation(bytes);
		assert.equal(new GifReader(bytes).frameInfo(1).width, independent ? 4 : 1);
	}
}

for (const palette of [new Uint32Array(), Uint32Array.of(0xff0000, 0)]) {
	await checkAnimation(
		native.encodeRgbaFast(frames, 4, 1, 3, palette, delays, 0, true),
	);
}

// Check both the copy and external buffer paths.
const palette = Uint32Array.from({ length: 256 }, (_, i) => i * 0x010101);
for (const width of [2, 256]) {
	const indices = Uint8Array.from({ length: width * width }, (_, i) => i);
	const bytes = native.encodeIndexedFast(
		indices,
		width,
		width,
		1,
		palette,
		Uint16Array.of(10),
		0,
		false,
	);
	assert.equal(bytes.length > 16 * 1024, width === 256);
	const decoded = new Uint8Array(indices.length * 4);
	new GifReader(bytes).decodeAndBlitFrameRGBA(0, decoded);
	for (let i = 0; i < indices.length; i++) {
		assert.equal(decoded[4 * i], indices[i]);
	}
}

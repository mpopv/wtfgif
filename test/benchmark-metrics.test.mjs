import { GifWriter } from "omggif";
import { expect, test } from "vitest";
import { median, validateAndMeasure } from "../scripts/bench/lib/metrics.mjs";

test.each([null, 0, 7])(
	"validates loop count %s separately from pixels",
	(loop) => {
		const bytes = new Uint8Array(512);
		const writer = new GifWriter(bytes, 16, 16, {
			loop,
			palette: [0, 0xffffff],
		});
		const pixels = new Uint8Array(16 * 16).fill(1);
		writer.addFrame(0, 0, 16, 16, pixels, { delay: 10 });
		writer.addFrame(0, 0, 16, 16, pixels, { delay: 10 });
		const gif = bytes.subarray(0, writer.end());
		const fixture = {
			id: "white",
			width: 16,
			height: 16,
			frameCount: 2,
			delay: 10,
			rgba: new Uint8Array(16 * 16 * 4 * 2).fill(255),
			loop,
		};
		expect(validateAndMeasure(gif, fixture, 128).loopCount).toBe(loop);
		const other = { ...fixture, loop: loop === 0 ? null : 0 };
		expect(() => validateAndMeasure(gif, other, 128)).toThrow(/loop count/);
		expect(
			validateAndMeasure(gif, other, 128, { strict: false }).loopCount,
		).toBe(loop);
	},
);

test("uses both middle samples for an even number of processes", () => {
	expect(median([10, 1, 6, 3])).toBe(4.5);
	expect(median([10, 1, 6])).toBe(6);
});

import { describe, expect, test, vi } from "vitest";
import { GifReader, GifWriter, type WasmCoreInstance } from "../src/index";
import { getWasmCoreModule } from "../src/wasm/runtime";
import { readGifFixture } from "./helpers/gif";

function solidFrames(colors: number[]): Uint8Array {
	const output = new Uint8Array(512);
	const writer = new GifWriter(output, 2, 1, { palette: [0xff0000, 0x00ff00] });
	for (const color of colors) {
		writer.addFrame(0, 0, 2, 1, Uint8Array.of(color, color));
	}
	return output.slice(0, writer.end());
}

test("a rejected second GIF cannot invalidate existing playback or allocate an entire animation", () => {
	const first = new GifReader(readGifFixture("partyparrot.gif"));
	const second = new GifReader(readGifFixture("catJAM-3x.gif"));
	const playback = first.preparePlayback({ backend: "wasm" });
	const expected = playback.getFrameBytes(0)!.slice();
	const wasm = getWasmCoreModule()!;
	const batch = vi.spyOn(
		wasm.WtfGifCore.prototype as WasmCoreInstance,
		"prepare_composited_rgba_scratch",
	);
	try {
		expect(() =>
			second.preparePlayback({ backend: "wasm", maxBytes: 65536 }),
		).toThrow(/maxBytes/);
		expect(batch).not.toHaveBeenCalled();
		const actual = new Uint8Array(expected.length);
		playback.copyFrame(0, actual);
		expect(actual).toStrictEqual(expected);
	} finally {
		batch.mockRestore();
		first.dispose();
		second.dispose();
	}
});

test.each([false, true])(
	"Wasm playback and exported views survive memory growth with deltas=%s",
	(deltas) => {
		const reader = new GifReader(solidFrames([0, 1]));
		const playback = reader.preparePlayback({ backend: "wasm", deltas });
		const pixels = playback.getFramePixels(1)!;
		const bytes = playback.getFrameBytes(1)!;
		const delta = playback.getFrame(1)!.changedPixels;
		const expected = pixels.slice();
		getWasmCoreModule()!.wasm_memory().grow(1);
		expect(pixels).toStrictEqual(expected);
		expect(bytes).toStrictEqual(new Uint8Array(expected.buffer));
		if (deltas) expect(delta).toStrictEqual(expected);
		const actual = new Uint32Array(2);
		playback.copyFrame(1, actual);
		expect(actual).toStrictEqual(expected);
		reader.dispose();
	},
);

describe.each(["javascript", "wasm"] as const)("%s playback", (backend) => {
	test.each(["auto", "indices", "sparse-rgba"] as const)(
		"the %s player draws uncomposited frames",
		(cache) => {
			const reader = new GifReader(solidFrames([0, 1]));
			const prepared = reader.prepareFrames({ backend, cache });
			const player = prepared.createPlayer();
			const expected = new Uint32Array(2);
			for (let index = 0; index < 2; index++) {
				prepared.copyFrame(index, expected);
				expect(player.next()).toStrictEqual(expected);
			}
			reader.dispose();
		},
	);

	test("an indexed cache counts a shared palette once", () => {
		const reader = new GifReader(solidFrames([0, 1]));
		const prepared = reader.prepareFrames({
			backend,
			cache: "indices",
			maxBytes: 1028,
		});
		expect(prepared.frames[0]!.palette).toBe(prepared.frames[1]!.palette);
		expect(prepared.byteLength).toBe(1028);
		expect(() =>
			reader.prepareFrames({ backend, cache: "indices", maxBytes: 1027 }),
		).toThrow(/maxBytes/);
		reader.dispose();
	});

	test("the player advances across gaps in the frame selection", () => {
		const reader = new GifReader(solidFrames([0, 1, 1, 0]));
		const prepared = reader.preparePlayback({
			backend,
			frameIndices: [1, 3],
			deltas: true,
		});
		const player = prepared.createPlayer();
		expect(player.next()).toStrictEqual(prepared.getFramePixels(1));
		expect(player.next()).toStrictEqual(prepared.getFramePixels(3));
		expect(player.currentIndex).toBe(3);
		reader.dispose();
	});

	test("a tight cache budget counts only distinct frames and all changed pixels", () => {
		const reader = new GifReader(solidFrames([0, 0, 1, 0]));
		const prepared = reader.preparePlayback({
			backend,
			dedupe: "all",
			maxBytes: 16,
		});
		expect(prepared.byteLength).toBe(16);
		expect(prepared.frames[0]!.pixels).toBe(prepared.frames[3]!.pixels);
		expect(() =>
			reader.preparePlayback({ backend, dedupe: "all", maxBytes: 15 }),
		).toThrow(/maxBytes/);
		expect(() =>
			reader.preparePlayback({ backend, dedupe: "none", maxBytes: 31 }),
		).toThrow(/maxBytes/);
		const delta = reader.preparePlayback({
			backend,
			dedupe: "all",
			deltas: true,
			maxBytes: 32,
		});
		expect(delta.byteLength).toBe(32);
		expect(delta.frames[3]!.changedPixels).toStrictEqual(
			prepared.frames[0]!.pixels,
		);
		expect(() =>
			reader.preparePlayback({
				backend,
				dedupe: "all",
				deltas: true,
				maxBytes: 31,
			}),
		).toThrow(/maxBytes/);
		reader.dispose();
	});

	test("an empty frame selection needs no cache", () => {
		const reader = new GifReader(solidFrames([0, 1]));
		const prepared = reader.preparePlayback({
			backend,
			frameIndices: [],
			maxBytes: 0,
		});
		expect(prepared.byteLength).toBe(0);
		expect(prepared.frames).toHaveLength(0);
		reader.dispose();
	});
});

test("global color tables retain separate transparent indices for RGBA and BGRA", () => {
	const output = new Uint8Array(128);
	const writer = new GifWriter(output, 1, 1, { palette: [0xff0000, 0x00ff00] });
	writer.addFrame(0, 0, 1, 1, Uint8Array.of(0), { transparent: 0 });
	writer.addFrame(0, 0, 1, 1, Uint8Array.of(0), { transparent: 1 });
	const reader = new GifReader(output.slice(0, writer.end()));
	reader.decodeAndBlitFrameRGBA(0, new Uint8Array(4));
	reader.decodeAndBlitFrameBGRA(1, new Uint8Array(4));
	const actual = new Uint8Array(4);
	reader.decodeAndBlitFrameRGBA(1, actual);
	expect(actual).toStrictEqual(Uint8Array.of(255, 0, 0, 255));
	reader.dispose();
});

test("single-frame compositing requests only the result it needs", () => {
	const reader = new GifReader(solidFrames([0, 1, 0]));
	const prepare = vi.spyOn(reader, "preparePlayback");
	const actual = new Uint8Array(8);
	reader.decodeAndBlitCompositedFrameBGRA(0, actual);
	expect(prepare).toHaveBeenCalledWith({ format: "bgra", frameIndices: [0] });
	expect(actual).toStrictEqual(Uint8Array.of(0, 0, 255, 255, 0, 0, 255, 255));
	reader.dispose();
});

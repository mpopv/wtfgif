import type { PreparedFrameFormat, WasmCoreInstance } from "../types";
import type { PixelRect } from "../utils/pixels";

const COMPOSITED_DELTA_MAGIC = 0x31444757;
const COMPOSITED_DELTA_VERSION = 1;
const COMPOSITED_DELTA_HEADER_LEN = 4;
const COMPOSITED_DELTA_ENTRY_LEN = 9;

type FrameVisitor = (
	index: number,
	pixels: Uint32Array,
	changedRect?: PixelRect | null,
	changedPixels?: Uint32Array,
) => void;

// The views are valid only during this call. A core allocation can grow
// WebAssembly memory and detach every view into the previous buffer.
export function visitWasmCompositedFrames(
	core: WasmCoreInstance,
	memory: WebAssembly.Memory,
	format: PreparedFrameFormat,
	deltas: boolean,
	requested: Uint8Array,
	canvasPixels: number,
	visit: FrameVisitor,
): void {
	const prepare = deltas
		? format === "rgba"
			? core.prepare_composited_delta_rgba_scratch
			: core.prepare_composited_delta_bgra_scratch
		: format === "rgba"
			? core.prepare_composited_rgba_scratch
			: core.prepare_composited_bgra_scratch;
	const length = prepare.call(core, requested);
	const pointer = core.composited_scratch_ptr();
	if (
		pointer <= 0 ||
		(pointer & 3) !== 0 ||
		pointer + length * Uint32Array.BYTES_PER_ELEMENT > memory.buffer.byteLength
	) {
		throw new Error("WebAssembly scratch buffer is out of bounds.");
	}
	const stream = new Uint32Array(memory.buffer, pointer, length);
	if (deltas) {
		visitDeltaFrames(stream, canvasPixels, visit);
		return;
	}

	let offset = 0;
	for (let index = 0; index < requested.length; index++) {
		if (!requested[index]) continue;
		if (offset + canvasPixels > length) {
			throw new Error("Prepared frame buffer is shorter than expected.");
		}
		visit(index, stream.subarray(offset, offset + canvasPixels));
		offset += canvasPixels;
	}
	if (offset !== length) {
		throw new Error("Prepared frame buffer has unused pixels.");
	}
}

function visitDeltaFrames(
	stream: Uint32Array,
	canvasPixels: number,
	visit: FrameVisitor,
): void {
	if (stream.length < COMPOSITED_DELTA_HEADER_LEN) {
		throw new Error("Native composited delta buffer is too short.");
	}
	if (stream[0] !== COMPOSITED_DELTA_MAGIC) {
		throw new Error("Native composited delta buffer has an invalid header.");
	}
	if (stream[1] !== COMPOSITED_DELTA_VERSION) {
		throw new Error("Unsupported native composited delta buffer version.");
	}
	const frameCount = stream[2]!;
	if (stream[3] !== canvasPixels) {
		throw new Error("Native composited delta canvas size mismatch.");
	}
	const tableEnd =
		COMPOSITED_DELTA_HEADER_LEN + frameCount * COMPOSITED_DELTA_ENTRY_LEN;
	if (tableEnd > stream.length) {
		throw new Error("Native composited delta frame table is truncated.");
	}
	for (let i = 0; i < frameCount; i++) {
		const entry = COMPOSITED_DELTA_HEADER_LEN + i * COMPOSITED_DELTA_ENTRY_LEN;
		const index = stream[entry]!;
		const fullStart = stream[entry + 1]!;
		const fullLength = stream[entry + 2]!;
		const x = stream[entry + 3]!;
		const y = stream[entry + 4]!;
		const width = stream[entry + 5]!;
		const height = stream[entry + 6]!;
		const deltaStart = stream[entry + 7]!;
		const deltaLength = stream[entry + 8]!;

		if (fullLength !== canvasPixels || fullStart + fullLength > stream.length) {
			throw new Error("Native composited delta full frame is invalid.");
		}
		if (deltaStart + deltaLength > stream.length) {
			throw new Error("Native composited delta pixels are invalid.");
		}
		if (deltaLength !== width * height) {
			throw new Error("Native composited delta rectangle is invalid.");
		}
		visit(
			index,
			stream.subarray(fullStart, fullStart + fullLength),
			deltaLength ? { x, y, width, height } : null,
			deltaLength
				? stream.subarray(deltaStart, deltaStart + deltaLength)
				: undefined,
		);
	}
}

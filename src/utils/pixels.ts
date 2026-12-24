export interface PixelRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export function findChangedRect(
	previous: ArrayLike<number>,
	current: ArrayLike<number>,
	width: number,
	height: number,
): PixelRect | null {
	const count = width * height;
	let last = count - 1;
	if (previous[0] !== current[0] && previous[last] !== current[last]) {
		return { x: 0, y: 0, width, height };
	}
	// Compare four indexed pixels at a time on aligned rows. Inspect the
	// two edge words again to get the exact pixel positions.
	if (
		width >= 8 &&
		previous instanceof Uint8Array &&
		current instanceof Uint8Array &&
		((width | previous.byteOffset | current.byteOffset) & 3) === 0
	) {
		const before = new Uint32Array(
			previous.buffer,
			previous.byteOffset,
			previous.byteLength >>> 2,
		);
		const after = new Uint32Array(
			current.buffer,
			current.byteOffset,
			current.byteLength >>> 2,
		);
		const words = diffEdges(before, after, width >>> 2, 0, (count >>> 2) - 1);
		if (!words) return null;
		let left = words.x * 4 + 3;
		let right = (words.x + words.width) * 4 - 4;
		const first = words.x * 4;
		const end = (words.x + words.width) * 4;
		for (let y = words.y; y < words.y + words.height; y++) {
			const row = y * width;
			for (let x = first; x < left; x++) {
				if (previous[row + x] !== current[row + x]) {
					left = x;
					break;
				}
			}
			for (let x = end - 1; x > right; x--) {
				if (previous[row + x] !== current[row + x]) {
					right = x;
					break;
				}
			}
			if (left === first && right === end - 1) break;
		}
		return {
			x: left,
			y: words.y,
			width: right - left + 1,
			height: words.height,
		};
	}
	let first = 0;
	// Compare four words at a time, even across row boundaries.
	// DataView permits unaligned reads. Check the edges by pixel.
	if (
		count >= 128 &&
		previous instanceof Uint8Array &&
		current instanceof Uint8Array
	) {
		const a = new DataView(
			previous.buffer,
			previous.byteOffset,
			previous.byteLength,
		);
		const b = new DataView(
			current.buffer,
			current.byteOffset,
			current.byteLength,
		);
		while (
			first + 15 <= last &&
			a.getUint32(first) === b.getUint32(first) &&
			a.getUint32(first + 4) === b.getUint32(first + 4) &&
			a.getUint32(first + 8) === b.getUint32(first + 8) &&
			a.getUint32(first + 12) === b.getUint32(first + 12)
		)
			first += 16;
		while (
			last - 15 >= first &&
			a.getUint32(last - 3) === b.getUint32(last - 3) &&
			a.getUint32(last - 7) === b.getUint32(last - 7) &&
			a.getUint32(last - 11) === b.getUint32(last - 11) &&
			a.getUint32(last - 15) === b.getUint32(last - 15)
		)
			last -= 16;
	}
	return diffEdges(previous, current, width, first, last);
}

function diffEdges(
	previous: ArrayLike<number>,
	current: ArrayLike<number>,
	width: number,
	first: number,
	last: number,
): PixelRect | null {
	while (first <= last && previous[first] === current[first]) first++;
	if (first > last) return null;
	while (last > first && previous[last] === current[last]) last--;
	const top = Math.floor(first / width);
	const leftEdge = first - top * width;
	const bottom = Math.floor(last / width);
	const rightEdge = last - bottom * width;
	if (top === bottom)
		return { x: leftEdge, y: top, width: rightEdge - leftEdge + 1, height: 1 };
	// Only changes outside the current columns can expand the rectangle.
	let left = Math.min(leftEdge, rightEdge);
	let right = Math.max(leftEdge, rightEdge);
	for (let y = top; y <= bottom; y++) {
		const row = y * width;
		for (let x = 0; x < left; x++)
			if (previous[row + x] !== current[row + x]) {
				left = x;
				break;
			}
		for (let x = width - 1; x > right; x--)
			if (previous[row + x] !== current[row + x]) {
				right = x;
				break;
			}
		if (left === 0 && right === width - 1) break;
	}
	return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

export function blitRectPixels(
	source: Uint32Array,
	target: Uint32Array,
	targetWidth: number,
	x: number,
	y: number,
	width: number,
	height: number,
): void {
	for (let row = 0; row < height; row++) {
		const src = row * width;
		const dst = (y + row) * targetWidth + x;
		target.set(source.subarray(src, src + width), dst);
	}
}

export function hashPixels(pixels: Uint32Array): number {
	let hash = 2166136261;
	for (let i = 0; i < pixels.length; i++) {
		hash ^= pixels[i]!;
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

export function pixelsEqual(a: Uint32Array, b: Uint32Array): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

export function findMatchingPixels(
	pixels: Uint32Array,
	bucket: Uint32Array[] | undefined,
): Uint32Array | null {
	if (!bucket) return null;
	for (const candidate of bucket) {
		if (pixelsEqual(candidate, pixels)) return candidate;
	}
	return null;
}

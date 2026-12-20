/** Binary alpha at the threshold, with transparent pixels cleared to zero. */
export function thresholdAlpha(rgba, alphaThreshold, Output = Uint8Array) {
	const output = new Output(rgba.length);
	for (let offset = 0; offset < rgba.length; offset += 4) {
		if (rgba[offset + 3] < alphaThreshold) continue;
		output[offset] = rgba[offset];
		output[offset + 1] = rgba[offset + 1];
		output[offset + 2] = rgba[offset + 2];
		output[offset + 3] = 255;
	}
	return output;
}

// RGBQuant counts colors in 64×64 regions. Keep each frame's row and
// column coordinates when building the shared palette.
export function encodeImageQOmggif(ImageQ, GifWriter, value, alphaThreshold) {
	const { width, height, frameCount, rgba, delay } = value;
	const framePixels = width * height;
	const pixels = new Uint32Array(thresholdAlpha(rgba, alphaThreshold).buffer);
	const frames = Array.from({ length: frameCount }, (_, frame) =>
		ImageQ.utils.PointContainer.fromUint32Array(
			pixels.subarray(frame * framePixels, (frame + 1) * framePixels),
			width,
			height,
		),
	);
	const colors = ImageQ.buildPaletteSync(frames, {
		paletteQuantization: "rgbquant",
		colors: 256,
	});
	const points = colors.getPointContainer().getPointArray();
	const transparentIndex = points.findIndex((point) => point.a === 0);
	const indices = new Map(points.map((point, i) => [point.uint32, i]));
	const palette = points.map(({ r, g, b }) => (r << 16) | (g << 8) | b);
	while (palette.length < 2 || (palette.length & (palette.length - 1)) !== 0) {
		palette.push(0);
	}
	const output = new Uint8Array(pixels.length * 2 + frameCount * 1024 + 8192);
	const writer = new GifWriter(output, width, height, { loop: 0, palette });
	const indexed = new Uint8Array(framePixels);
	for (let frame = 0; frame < frameCount; frame++) {
		const mapped = ImageQ.applyPaletteSync(frames[frame], colors, {
			imageQuantization: "nearest",
		}).getPointArray();
		for (let i = 0; i < framePixels; i++) {
			indexed[i] = indices.get(mapped[i].uint32);
		}
		writer.addFrame(0, 0, width, height, indexed, {
			delay: typeof delay === "number" ? delay : delay[frame],
			disposal: 2,
			...(transparentIndex === -1 ? {} : { transparent: transparentIndex }),
		});
	}
	return output.slice(0, writer.end());
}

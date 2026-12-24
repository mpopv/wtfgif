# wtfgif

[![npm version](https://img.shields.io/npm/v/wtfgif)](https://www.npmjs.com/package/wtfgif)
[![CI](https://github.com/mpopv/wtfgif/actions/workflows/ci.yml/badge.svg)](https://github.com/mpopv/wtfgif/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/wtfgif)](LICENSE)

Fast GIF encoding and omggif-compatible decoding for Node.js, browsers, Web
Workers, and edge runtimes.

Use `wtfgif/encode` to turn RGBA frames into an animated GIF. Use `wtfgif` to
also read GIFs, edit playback, or supply your own palette.

- **Choose the file size or the speed.** The default mode, `"smallest"`,
  compares two compression methods for each image. It keeps the shorter result.
  The `"fastest"` mode skips the full LZW dictionary. Both modes give the same
  decoded pixels, frame delays, and binary transparency.
- **Encode with WebAssembly.** The Rust encoder uses SIMD when available.
  You can use it without a native addon.
- **Read and edit GIFs.** `GifReader` and `GifWriter` use the omggif API.
  You can change frame delays and repeat counts without encoding the pixels again.
- **Use TypeScript.** The package includes type declarations.

<!-- benchmark:readme-pareto-chart:start -->
![Encode time against file size for 18 GIF encoder configurations](docs/encoder-pareto.svg)

*Encode time against file size for 18 encoder configurations on the same animation. [How it was measured](#speed-against-file-size).*
<!-- benchmark:readme-pareto-chart:end -->

## Install

```sh
npm install wtfgif
```

## Quick start

```ts
import { writeFile } from "node:fs/promises";
import { encodeRgbaGifFrames, initializeWasmGlobally } from "wtfgif/encode";

await initializeWasmGlobally(); // Once, when your app starts.

const width = 64;
const height = 64;
const red = new Uint8Array(width * height * 4);
const blue = new Uint8Array(width * height * 4);
for (let i = 0; i < red.length; i += 4) {
  red.set([255, 0, 0, 255], i);
  blue.set([0, 0, 255, 255], i);
}

const gif = encodeRgbaGifFrames({
  width,
  height,
  frames: [red, blue],
  delay: 50, // 50 hundredths of a second is 500 ms.
  loop: 0, // Repeat forever.
  // mode: "fastest", // Use run codes only.
});

await writeFile("out.gif", gif);
```

Each frame holds `width × height × 4` bytes in the same RGBA order as `ImageData.data`.

### From a canvas

```ts
import { encodeRgbaGifFrames, initializeWasmGlobally } from "wtfgif/encode";

await initializeWasmGlobally();

const canvas = document.createElement("canvas");
canvas.width = 128;
canvas.height = 128;
const context = canvas.getContext("2d", { willReadFrequently: true })!;

const frames = images.map((image) => {
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
});

const gif = encodeRgbaGifFrames({ width: 128, height: 128, frames, delay: 10, loop: 0 });
const url = URL.createObjectURL(new Blob([gif], { type: "image/gif" }));
```

### Decode a GIF

```ts
import { readFile } from "node:fs/promises";
import { GifReader, initializeWasmGlobally } from "wtfgif";

await initializeWasmGlobally(); // Optional: prepares frames in WebAssembly.

const reader = new GifReader(await readFile("in.gif"));
const playback = reader.preparePlayback(); // Every frame composited, disposal applied.

for (let i = 0; i < reader.numFrames(); i++) {
  const rgba = new Uint8Array(reader.width * reader.height * 4);
  playback.copyFrame(i, rgba);
  console.log(`frame ${i} shows for ${playback.frames[i].delay * 10} ms`);
}

playback.dispose();
reader.dispose();
```

## Replacing omggif

Change the import statement.

```diff
- import { GifReader, GifWriter } from "omggif";
+ import { GifReader, GifWriter } from "wtfgif";
```

Both classes accept plain arrays, typed arrays, and Node.js buffers.

- `GifWriter` writes LZW codes without a full dictionary. This can increase the file size.
- In Node.js, `GifReader` loads WebAssembly on first use. In a browser, the reader
  uses JavaScript until you call `await initializeWasmGlobally()`.
- Both decoders put interlaced rows in display order. On short images, this can
  give different pixels from omggif.

Use `reader.preparePlayback()` to keep decoded frames for repeated playback.
Use `reader.decodeAndBlitCompositedFrameRGBA(index, pixels)` to get one frame.
The decoder applies the disposal rule for each preceding frame.

Use `reader.preparePlayback({ maxBytes: 8 * 1024 * 1024 })` to limit stored
pixel data to 8 MiB. The reader throws an error if the frames exceed this limit.
The decoder also needs temporary memory. Prepared frames stay valid when other
operations increase WebAssembly memory. Call `dispose()` when you finish playback.

## Performance and tradeoffs

The charts show results for 3.5.0. See the
[encoder experiments](docs/encoder-experiments.md) for a comparison of each
change with the published 3.4.0 package.

<!-- benchmark:readme-corpus:start -->
These results use the 128×128 MakeEmoji animation with 8 frames.
The first two times measure the first encode after initialization.
The total includes the package import, initialization, and first encode in the same process.

| Encoder | Median encode | 95th percentile | Median total | Bytes | RGB PSNR |
| --- | ---: | ---: | ---: | ---: | ---: |
| wtfgif smallest (default) | 1.070 ms | 1.221 ms | 23.15 ms | 41,151 | 34.12 dB |
| wtfgif fastest | 0.617 ms | 1.141 ms | 22.66 ms | 74,328 | 34.12 dB |
| image-q + omggif | 208.086 ms | 211.301 ms | 211.08 ms | 38,339 | 31.47 dB |
| sharp | 22.771 ms | 23.303 ms | 47.14 ms | 76,024 | 40.80 dB |

All four results preserve binary transparency, frame delays, and the loop count.
Higher PSNR indicates less RGB error.

Across 10 animations, image-q + omggif took 362.1× as long to encode
as wtfgif in fastest mode. [sharp](https://sharp.pixelplumbing.com/) took 39.1× as long.
The files from fastest mode were 1.37× the size of the image-q files and 1.17× the size
of the sharp files. The default mode used 1.74× the time and 0.62× the bytes
of fastest mode. These ratios are geometric means. Sharp measured higher RGB
PSNR than wtfgif on 6 of the 10 animations.

![wtfgif speedup over image-q + omggif and sharp on ten RGBA workloads](docs/corpus-speedup.svg)

The tests ran on an Apple M3 Pro with Node.js 22.23.4.
Each encoder used 40 fresh processes per animation.
See [the samples](benchmarks/corpus.json) for the wtfgif source at `aeb1876`.
<!-- benchmark:readme-corpus:end -->

### Speed against file size

<!-- benchmark:readme-pareto:start -->
The chart compares 18 encoder configurations in Node.js on the same MakeEmoji animation.
Transparency matched fewer than 100% of pixels for gifencoder (99.77%), gif-encoder-2 (99.77%), and ffmpeg.wasm (85.88%).
The dashed line shows the time and size frontier for wtfgif fastest, wtfgif smallest, gifenc, and image-q + omggif.
Diamonds mark the frontier when RGB PSNR is a third criterion. These files have correct transparency, frame delays and loop count.
Each median in the [results table](BENCHMARKS.md#speed-against-file-size) uses 40 fresh processes per
encoder. See [`benchmarks/pareto.json`](benchmarks/pareto.json). gif.js
needs browser workers, so it appears only in the Chrome comparison below.
<!-- benchmark:readme-pareto:end -->

### In the browser

<!-- benchmark:readme-browser:start -->
![Encode time in Chrome for wtfgif's two modes and five other GIF encoders](docs/encoder-race.svg)

Encoding the same 8-frame 128×128 MakeEmoji animation through each library's
public API in Chrome 159.0.8154.108, wtfgif took **0.680 ms** (73 KiB) in its fastest mode and
**1.110 ms** (40 KiB) in its smallest mode. The other five took
85–141 ms (**125×–208× slower than the fastest mode**)
and wrote 37 KiB–79 KiB. Each median uses 15 fresh browser processes
per encoder. See [`benchmarks/encoder-race.json`](benchmarks/encoder-race.json).
<!-- benchmark:readme-browser:end -->

### File size, color quality, and memory

- **Compression.** The fastest mode uses codes for runs of one color.
  This works well for flat colors and transparent backgrounds. Photographs
  and noise can give larger files. The default mode also tries dictionary
  compression. It never writes a larger file than the fastest mode.
- **Color.** The default encoder builds one palette for the animation.
  When the colors do not fit, the encoder can group similar colors in histogram
  cells. Pixels in a cell can share one palette entry. Individual pixels can
  have a closer palette color. Use `mapping: "nearest"` to select it.
  The encoder does not dither, so gradients can
  show bands. Use `paletteMode: "local"` in `wtfgif` for a palette per frame.

<!-- benchmark:readme-startup:start -->
- **Startup time.** Call `initializeWasmGlobally()` once at startup. It loads
  WebAssembly and encodes test images. The median time to load and initialize
  wtfgif was **22.0 ms** across 400 fresh Node.js processes in the default mode.
  The total time in the table includes this work.
<!-- benchmark:readme-startup:end -->
- **Memory stays allocated.** WebAssembly memory can grow but never shrink, and
  wtfgif keeps its buffers for the next encode. The dictionary uses about
  256 KiB more than in 3.4.0. The exact color table uses another 30 KiB.
  In a test with 30 frames at 1920×1080, the default encoder held
  375.8 MiB of WebAssembly memory. The test repeated the
  MakeEmoji images in tiles. Encoding a 1×1 image next did not reduce memory
  use. Allow space for the largest animation, the RGBA input and the GIF.

[BENCHMARKS.md](BENCHMARKS.md) has the full methodology, every fixture, and the
raw results. Reproduce them with `npm run bench` (the corpus and the
speed-against-size comparison) and `npm run bench:race`.

## API

### `wtfgif/encode`

Use this entry point for RGBA encoding.

#### `initializeWasmGlobally(): Promise<void>`

Call this function once before the first encode. It loads the SIMD build
when the runtime supports it. It prepares both compression methods with
fixed test images to reduce the time for the first real encode.

#### `encodeRgbaGifFrames(options): Uint8Array`

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `width`, `height` | `number` | required | Size in pixels, 1–65535. |
| `frames` | `Uint8Array` or `Uint8ClampedArray`, or an array of them | required | RGBA pixels: one buffer per frame, or every frame back to back. |
| `frameCount` | `number` | inferred | Number of frames when `frames` is one buffer. |
| `delay` | `number`, `number[]`, or `Uint16Array` | `0` | Delay in hundredths of a second, for every frame or per frame. |
| `loop` | `number` or `null` | play once | `0` repeats forever. Use 1–65535 for a fixed repeat count. |
| `alphaThreshold` | `number` | `128` | Alpha values below this become transparent. |
| `mapping` | `"cell"` or `"nearest"` | `"cell"` | Choose one color for each histogram cell or the nearest palette color for each opaque pixel. |
| `independentFrames` | `boolean` | `false` | Write every frame as a complete, full-canvas image. Files get larger, but frames can be reordered without decoding (see `CompiledGif` below). |
| `mode` | `"smallest"` or `"fastest"` | `"smallest"` | Use both compression methods or only run codes. |

Use integers in the specified range. Fractions, `NaN`, and strings cause errors.
When you supply separate frame buffers, the encoder ignores extra bytes at the end of each buffer.

### `wtfgif`

Use this entry point for encoding, decoding, and GIF editing.

| Export | Purpose |
| --- | --- |
| `GifReader`, `GifWriter` | omggif-compatible decoder and indexed-frame writer. |
| `encodeRgbaGifFrames` | Use the RGBA encoder with a fixed `palette`, per-frame palettes, or `quantization` (`"quality"`, `"fast"`, or `"exact"`). |
| `encodeIndexedGifFrames` | Encode frames that are already palette indices. |
| `compileGif`, `CompiledGif` | Change delays or the loop count, reverse, or boomerang an existing GIF without re-encoding its pixels. |
| `initializeWasmGlobally`, `initializeWasmModule` | Load the WebAssembly core. |

```ts
import { compileGif } from "wtfgif";

const compiled = compileGif(gifBytes);
const twiceAsFast = compiled.withDelays(5).toUint8Array();
const backwards = compiled.reverseFrames(); // Needs independent, full-canvas frames.
```

When you use `GifWriter.addFrameDelta`, pass the complete indexed canvas.
The writer finds the pixels that changed.

For automatic disposal, omit `disposal` on each transparent frame. The
writer clears the visible area after each frame. If you set `disposal`
to `2`, the writer must also clear pixels that earlier frames left on
the canvas. This can require a larger rectangle and increase the file size.

For a loop with a transparent first frame, keep the complete output buffer
until `end()` returns. If later frames leave pixels on the canvas, `end()`
can increase the first clear area and move later frames in the buffer.

Use `independentFrames: true` in either entry point to prepare frames for
reordering. This also works with zero delay. In the full package, the default
quality encoder supports `delta: true` in both compression modes. Do not combine
it with `independentFrames: true`.

Use `mapping: "nearest"` with the global WebAssembly quality encoder in either
entry point. This minimizes squared RGB error for the selected palette.
It can increase file size and encode time.

In the full package, use `paletteMode: "local"` for a separate palette in
each frame. When you call `initializeWasmGlobally()`, the full package
prepares the global encoder and reserves 4 MiB for input. It also prepares
both local compression methods with two fixed 16×16 images.
Local palettes use `mode: "fastest"` by default. This writes
literal codes. Select `mode: "smallest"` with WebAssembly to try dictionary
compression and keep the shorter stream for each frame.
Omit `mapping` for local palettes, a supplied palette, or the native addon.

### Edge runtimes

Use static imports for a runtime that requires a WebAssembly module at build time.

```ts
import { encodeRgbaGifFrames, initializeWasmModule } from "wtfgif/encode";
import initWasm, * as wasm from "wtfgif/wasm-encode";
import wasmModule from "wtfgif/wasm-encode/wasm";

await initializeWasmModule({ ...wasm, default: initWasm }, wasmModule);
```

## Compatibility

- Node.js `^20.16.0 || >=22.3.0`, as ES modules or CommonJS.
- Browsers and Web Workers with WebAssembly. SIMD is used when available.
- Cloudflare Workers and Vercel Edge.
- `wtfgif/global` also assigns the package to `window.wtfgif`.

CI checks the output with omggif, libvips, Chromium, Firefox, and WebKit.
It also checks that scalar and SIMD builds give identical bytes on the test set.
The Vite tests install the packed package and run both entry points in Chromium
in development and production.

## Contributing

Bug reports and focused pull requests are welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md) for setup and the release checks.

## License

[MIT](LICENSE)

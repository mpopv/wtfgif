# Benchmarks

Run the Node.js benchmarks with the following command.

```bash
npm run bench
```

The current results use a local source build. The
[encoder experiments](docs/encoder-experiments.md) compare each change with
the published 3.4.0 package. The older measurements below keep their original
software versions.

## Representative corpus

The test uses ten animations. It compares the two wtfgif modes with
image-q plus omggif and with sharp. Each encoder must select its palette,
map the pixels, and return a complete GIF. The validator checks the dimensions,
frame count, delays, loop count, and binary transparency after encoding.

The test calls `wtfgif/encode` with a separate array for each RGBA frame.
The other encoders receive contiguous RGBA data. The alpha threshold is 179.
The sharp adapter applies this threshold inside the timed call.

Each sample runs in a fresh Node.js process. The test changes the order of
the encoders between samples. Each process loads and initializes one encoder.
During initialization, sharp encodes a fixed 2×2 animation. This starts
the libvips GIF writer and worker threads. The default wtfgif encoder
reserves a 4 MiB input buffer and encodes fixed test images. It uses no
pixels from the test set for this step.
The local palette test uses the full package. It does the same preparation
and also encodes two fixed 16×16 frames with both local compression methods.

After input allocation, the test fills 64 MiB of unrelated memory and yields
for one event loop turn. The encode timer starts before wtfgif copies the
input to WebAssembly. It stops when the encoder returns the GIF. The test
records load and initialization time separately. Each median uses 40 fresh
processes per configuration. The JSON file identifies the machine and runtime.

The 3.4.0 tests keep each image's width and height for RGBQuant. Earlier tests
put the pixels in one row. That changed how RGBQuant counted colors in each
region. The tests also keep binary alpha for gifencoder and gif-encoder-2.
Use the new results for comparisons with those encoders.

<!-- benchmark:corpus-receipt:start -->
The benchmark used package version 3.4.0 at commit
`641e25d13fc0a5ad74b2600522ac50bb50f91419`.
The benchmark command rebuilds both scalar and SIMD quality Wasm before bundling.

| Fixture | Shape | wtfgif | image-q + omggif | sharp | vs image-q + omggif | vs sharp | Size vs image-q + omggif | Size vs sharp |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| MakeEmoji production sample | 128×128×8 | 0.705 ms | 208.824 ms | 23.925 ms | **296.15×** | **33.93×** | 1.95× | 0.99× |
| Photographic animation | 128×96×8 | 0.445 ms | 70.094 ms | 13.125 ms | **157.52×** | **29.50×** | 1.52× | 1.35× |
| Pixel art | 64×64×12 | 0.187 ms | 28.253 ms | 2.816 ms | **150.75×** | **15.02×** | 0.68× | 2.46× |
| Smooth gradients | 128×128×8 | 0.666 ms | 252.640 ms | 37.895 ms | **379.55×** | **56.93×** | 1.00× | 0.60× |
| Deterministic noise | 128×128×8 | 0.465 ms | 129.463 ms | 53.909 ms | **278.29×** | **115.88×** | 7.28× | 1.22× |
| Transparent edges | 128×128×8 | 0.471 ms | 143.851 ms | 16.106 ms | **305.42×** | **34.20×** | 1.01× | 0.64× |
| Disjoint frame palettes | 128×128×8 | 0.377 ms | 73.868 ms | 4.385 ms | **196.10×** | **11.64×** | 1.96× | 1.97× |
| Nearly static animation | 128×128×12 | 0.254 ms | 94.069 ms | 5.340 ms | **369.90×** | **21.00×** | 0.37× | 2.41× |
| Tiny animation | 16×16×6 | 0.128 ms | 57.778 ms | 6.484 ms | **451.47×** | **50.66×** | 1.16× | 0.41× |
| One-megapixel animation | 512×512×4 | 2.899 ms | 2789.060 ms | 146.465 ms | **962.08×** | **50.52×** | 1.96× | 1.71× |

Against image-q + omggif the observed range is 150.75×–962.08×, with a 305.79× geometric-mean
speedup, and wtfgif's files are 0.37×–7.28× the size (1.38× geometric mean). Against
sharp the range is 11.64×–115.88× (34.09× geometric mean), and wtfgif's files are
0.41×–2.46× the size (1.18× geometric mean).

### Smallest mode

| Fixture | Smallest | Bytes | Size vs fastest | Time vs fastest | vs image-q + omggif | vs sharp | Size vs image-q + omggif | Size vs sharp |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| MakeEmoji production sample | 1.283 ms | 41,422 | 0.55× | 1.82× | **162.77×** | **18.65×** | 1.08× | 0.54× |
| Photographic animation | 1.055 ms | 56,267 | 0.61× | 2.37× | **66.46×** | **12.44×** | 0.93× | 0.82× |
| Pixel art | 0.233 ms | 1,263 | 0.41× | 1.24× | **121.18×** | **12.08×** | 0.28× | 1.00× |
| Smooth gradients | 1.580 ms | 27,744 | 0.87× | 2.37× | **159.92×** | **23.99×** | 0.87× | 0.52× |
| Deterministic noise | 1.181 ms | 126,386 | 0.84× | 2.54× | **109.62×** | **45.64×** | 6.15× | 1.03× |
| Transparent edges | 0.793 ms | 14,265 | 0.95× | 1.68× | **181.42×** | **20.31×** | 0.96× | 0.60× |
| Disjoint frame palettes | 0.930 ms | 17,449 | 0.51× | 2.47× | **79.42×** | **4.72×** | 1.00× | 1.00× |
| Nearly static animation | 0.434 ms | 1,393 | 0.41× | 1.71× | **216.91×** | **12.31×** | 0.15× | 1.00× |
| Tiny animation | 0.122 ms | 2,061 | 0.77× | 0.96× | **472.14×** | **52.98×** | 0.90× | 0.32× |
| One-megapixel animation | 9.912 ms | 613,784 | 0.52× | 3.42× | **281.39×** | **14.78×** | 1.02× | 0.90× |

The smallest mode gives the same pixels as the fastest mode. It also codes
each image with full-dictionary LZW and keeps the shorter stream, so it is
never larger. Its files are 0.41×–0.95× the fastest mode's (0.62× geometric
mean) at 0.96×–3.42× its time (1.94×).

### Quality

| Fixture | wtfgif PSNR | image-q + omggif PSNR | sharp PSNR | wtfgif SSIM | image-q + omggif SSIM | sharp SSIM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MakeEmoji production sample | 34.12 dB | 31.47 dB | 40.80 dB | 0.9841 | 0.9844 | 0.9972 |
| Photographic animation | 38.21 dB | 38.48 dB | 49.70 dB | 0.9781 | 0.9895 | 0.9985 |
| Pixel art | lossless | lossless | 55.28 dB | 1.0000 | 1.0000 | 1.0000 |
| Smooth gradients | 27.79 dB | 12.60 dB | 35.14 dB | 0.7424 | 0.8828 | 0.9141 |
| Deterministic noise | 26.31 dB | 10.34 dB | 25.74 dB | 0.9854 | 0.8395 | 0.9898 |
| Transparent edges | 36.70 dB | 31.06 dB | 37.93 dB | 0.9965 | 0.9962 | 0.9974 |
| Disjoint frame palettes | lossless | lossless | 51.12 dB | 1.0000 | 1.0000 | 0.9986 |
| Nearly static animation | lossless | lossless | 50.49 dB | 1.0000 | 1.0000 | 0.9990 |
| Tiny animation | 28.43 dB | 22.24 dB | 50.12 dB | 0.9767 | 0.9843 | 0.9998 |
| One-megapixel animation | 28.82 dB | 27.53 dB | 33.52 dB | 0.9704 | 0.9797 | 0.9898 |

sharp measures higher RGB PSNR than wtfgif on 6 of the 10 workloads. It can
choose a separate palette for each frame, while wtfgif builds one palette for
the whole animation. wtfgif keeps every source-opaque color exactly when the
animation fits in one palette ("lossless" above).

These results describe the 10 committed fixtures on the recorded Apple M3 Pro
and Node.js v22.23.4 runtime. They do not claim codec-only performance, equal
output size, or unmeasured hardware and runtimes.

Every category exceeds 100× over image-q + omggif on its first real encode after
initialization. The pixel art fixture has the narrowest margin at 150.75×, followed by
photographic animation at 157.52×. No result depends on a known palette, source cache,
previous result, or reduced-quality mode.

![wtfgif speedup across the arbitrary-RGBA corpus](docs/corpus-speedup.svg)

The chart comes from the same receipt as the tables. Run `npm run bench:charts`
to generate it. Bar length is speedup on a logarithmic axis. The labels give all
three median encode times, wtfgif's output size relative to each baseline, and
source-relative RGB quality for every encoder. "Lossless" means every
source-opaque RGB pixel survived palette mapping exactly. All outputs must have
the specified dimensions, delays, loop count, and binary alpha.

The JavaScript baseline uses image-q `rgbquant` palette generation and
nearest-color mapping followed by omggif LZW. The native baseline is sharp
0.35.5 with libvips 8.18.7 at `gif({ effort: 1, dither: 0 })`, its
fastest setting, without dithering to match wtfgif. sharp receives RGBA with
alpha already thresholded. The adapter applies the threshold
inside its timed call. Each sharp process first encodes a fixed 2×2 animation
so that libvips' one-time saver and thread-pool setup stays outside the clock,
as wtfgif's initialization does. In the main table wtfgif runs its fastest
mode: its global quality quantizer, run-aware LZW codes, and changed-rectangle
frames. The default smallest mode, in its own table, adds full-dictionary
LZW. The algorithms can select
different indexed pixels, so the receipt reports output bytes, opaque-source
RGB PSNR, and per-frame SSIM after binary alpha compositing against black.
The validator checks the frame count and playback settings after encoding.

[`benchmarks/corpus.json`](benchmarks/corpus.json) records initialization and
encode times in process order. For each process, we add package loading and
initialization to the first encode time. We then take the median of those sums.
The totals exclude process launch, input preparation, and cache eviction.
The corpus covers real small images, photographic content,
flat pixel art, gradients, noise, transparency, disjoint frame palettes, similar
adjacent frames, tiny animations, and a one-megapixel workload. Add the
optional three-megapixel fixture with `npm run bench:corpus:stress`.
<!-- benchmark:corpus-receipt:end -->

## Speed against file size

```bash
npm run bench:pareto
```

<!-- benchmark:pareto-receipt:start -->
The receipt records wtfgif 3.4.0 at clean commit
`641e25d13fc0a5ad74b2600522ac50bb50f91419` and uses the corpus timing boundary above: one
first encode of the MakeEmoji production sample (128×128×8) per fresh Node process,
40 processes per configuration.

| Configuration | Median | Bytes | PSNR | SSIM | Alpha match | Frontier |
| --- | ---: | ---: | ---: | ---: | ---: | :---: |
| **wtfgif fastest** | 0.661 ms | 74,914 | 34.12 dB | 0.9841 | 100% | yes |
| **wtfgif smallest** | 1.283 ms | 41,422 | 34.12 dB | 0.9841 | 100% | yes |
| sharp effort 1 | 23.694 ms | 76,024 | 40.80 dB | 0.9972 | 100% |  |
| sharp effort 4 | 35.907 ms | 76,091 | 41.25 dB | 0.9975 | 100% |  |
| magick-wasm | 37.809 ms | 67,490 | 40.18 dB | 0.9954 | 100% |  |
| gifencoder | 53.653 ms | 75,939 | 31.48 dB | 0.9827 | 99.77% |  |
| gif-encoder-2 | 54.956 ms | 75,939 | 31.48 dB | 0.9827 | 99.77% |  |
| ffmpeg.wasm | 61.064 ms | 54,906 | 32.13 dB | 0.8186 | 85.88% |  |
| wasm-vips effort 1 | 62.093 ms | 76,103 | 40.83 dB | 0.9972 | 100% |  |
| sharp effort 7 | 137.897 ms | 75,339 | 41.80 dB | 0.9976 | 100% |  |
| sharp defaults | 151.039 ms | 75,642 | 41.79 dB | 0.9976 | 100% |  |
| modern-gif | 157.002 ms | 43,114 | 32.65 dB | 0.9898 | 100% |  |
| gifski-wasm | 157.879 ms | 77,123 | 40.40 dB | 0.9979 | 100% |  |
| **gifenc** | 176.280 ms | 39,101 | 34.54 dB | 0.9832 | 100% | yes |
| **image-q + omggif** | 201.190 ms | 38,339 | 31.47 dB | 0.9844 | 100% | yes |
| sharp effort 10 | 257.218 ms | 75,247 | 41.81 dB | 0.9976 | 100% |  |

- **wtfgif fastest**: wtfgif/encode with mode: "fastest": global quality quantization, run-aware LZW, and changed-rectangle frames.
- **wtfgif smallest**: wtfgif/encode with mode: "smallest", the default: full-dictionary LZW where it is shorter than the run-aware stream.
- **image-q + omggif**: image-q RGBQuant global palette over thresholded frames, nearest mapping, and omggif LZW.
- **gifenc**: global gifenc rgb565 quantize over opaque pixels, applyPalette per frame, gifenc LZW.
- **modern-gif**: modern-gif Encoder with 255 colors on the main thread, alpha thresholded first.
- **sharp effort 1**: sharp (libvips + cgif + libimagequant) gif({ effort: 1, dither: 0 }), alpha thresholded first.
- **sharp effort 4**: sharp (libvips + cgif + libimagequant) gif({ effort: 4, dither: 0 }), alpha thresholded first.
- **sharp effort 7**: sharp (libvips + cgif + libimagequant) gif({ effort: 7, dither: 0 }), alpha thresholded first.
- **sharp effort 10**: sharp (libvips + cgif + libimagequant) gif({ effort: 10, dither: 0 }), alpha thresholded first.
- **sharp defaults**: sharp gif() defaults (effort 7, dither 1.0), alpha thresholded first.
- **gif-encoder-2**: gif-encoder-2 defaults (NeuQuant), binary alpha with a transparent color key.
- **gifencoder**: gifencoder defaults (NeuQuant), binary alpha with a transparent color key.
- **gifski-wasm**: gifski-wasm defaults, alpha thresholded first.
- **wasm-vips effort 1**: wasm-vips (libvips + cgif + libimagequant in Wasm) gifsave effort 1, dither 0, alpha thresholded first.
- **magick-wasm**: @imagemagick/magick-wasm GIF defaults with restore-to-background disposal, alpha thresholded first.
- **ffmpeg.wasm**: @ffmpeg/core palettegen + paletteuse (one palette, default dithering), alpha thresholded first.

A configuration is on the frontier when no other is at least as fast and at
least as small, and strictly better in one of them. Libraries without an
alpha-threshold option receive alpha already thresholded inside their timed
call. For gif-encoder-2 and gifencoder, we set a color key and keep the binary alpha.
The external Wasm libraries and sharp encode a fixed 2×2 animation during initialization.
wtfgif uses its standard initialization. The PSNR here counts
a pixel decoded transparent where the source is opaque as black.
gif.js and gif.js.optimized render in browser Web Workers and do not run in Node. FFmpeg (GPL-2.0) and gifski (AGPL-3.0) are
development dependencies of this benchmark only. The published package does
not include or link them.
Run `npm run bench:pareto` to measure it and `npm run bench:charts` to render
[`docs/encoder-pareto.svg`](docs/encoder-pareto.svg).
<!-- benchmark:pareto-receipt:end -->

## Startup in 3.4.0 (historical)

This separate test compares the published 3.3.1 package with the 3.4.0 build
at `641e25d`. It uses `wtfgif/encode` on an Apple M3 Pro with Node.js 22.23.4.
It encodes the eight 128×128 MakeEmoji frames. The test alternates the order
of the versions for 41 pairs in each mode.

Each process prepares eight frame arrays before loading the package.
The first timer measures the import and `initializeWasmGlobally()`.
The process then fills 64 MiB and yields once. The second timer measures
the first encode. The total is the median of the two times added in each
process. It excludes process launch, input preparation, and the pause.

| Mode | Version | Load and initialize | First encode | Total | GIF bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| Default | 3.3.1 | 36.643 ms | 1.330 ms | 38.016 ms | 41,422 |
| Default | 3.4.0 | 26.702 ms | 1.310 ms | 28.032 ms | 41,422 |
| Fastest | 3.3.1 | 36.552 ms | 0.668 ms | 37.332 ms | 74,914 |
| Fastest | 3.4.0 | 26.170 ms | 0.732 ms | 26.807 ms | 74,914 |

Most of the reduction came from initialization. The median encode time
in fastest mode increased by 0.064 ms in this test. The median difference
within pairs was 0.010 ms. Both modes produced the same bytes as their
3.3.1 equivalents. See [the raw samples](benchmarks/startup.json).

A second test starts encoding immediately after initialization. It includes
the time to read the input. Run it with the following command.

```bash
BENCH_PHASES=1 BENCH_ITERATIONS=21 npm run bench:rgba:cold:encode
```

In fastest mode the median was 27.042 ms inside the worker and 61.167 ms
including process launch. The image-q plus omggif results were 252.777 ms
and 291.745 ms respectively. This test uses one contiguous input buffer.

## Optimization profile (historical diagnostic receipt)

A source-built 3.0.19 SIMD Wasm profile split an earlier first public encode into its
JavaScript and Wasm phases. Each median below comes from 120 fresh Node
processes after normal source-independent initialization, a 64 MiB unrelated
memory eviction, and one event-loop yield. The fixture is first touched after
the clock starts.

| Fixture | Reserve | RGBA copy in | Wasm encoder | GIF copy out | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| MakeEmoji production sample | 0.003 ms | 0.015 ms | 0.332 ms | 0.024 ms | 0.376 ms |
| Photographic animation | 0.003 ms | 0.012 ms | 0.168 ms | 0.022 ms | 0.207 ms |

Wasm therefore accounted for about 88% of that MakeEmoji boundary. A historical
4,000-repeat sampling run on that candidate resolved native Wasm
symbols without changing the public timing boundary: about 42% of samples were
in quality-histogram construction, 22% in nearest-palette search, 20% in
literal-LZW mapping and emission, and 16% elsewhere. These percentages guide
future work; the corpus table above is the authoritative latency receipt.

## Mixed-alpha and Wu initialization A/B

This earlier experiment added two additional real encoder call graphs
with fixed synthetic pixels: one begins opaque and contains sparse transparent
pixels, while the other occupies 2,560 coarse cells with unequal counts so it
reaches the normal-resolution Wu planner. These calls happen during explicit
app initialization. They do not inspect or retain user pixels, palettes, or
encoded results.

Against the previous committed initialization, alternating fresh-process A/B
runs measured paired-median first-encode improvements of **1.1896×** on
MakeEmoji, **1.0384×** on photographic content, **1.0750×** on pixel art,
**1.0160×** on gradients, **1.0327×** on noise, **1.0676×** on transparency,
**1.0859×** on disjoint palettes, **1.0256×** on nearly-static animation,
**1.0701×** on tiny animation, and **1.0050×** on the one-megapixel control.
The MakeEmoji, gradient, and exact/small controls used 80–120 pairs after 64
MiB cache eviction. Every candidate emitted the same complete-GIF SHA-256 as
its baseline before timing was considered.

Several exact-output screens were rejected rather than folded into the public
encoder:

- Replacing `new Uint8Array(outputView)` with either typed-array `slice()` or
  `ArrayBuffer.slice()` made GIF ownership copy-out 18% or 28% slower in 300
  paired fresh processes.
- Removing the compiler's `cold` placement hint from nearest-palette search
  left Wasm size unchanged and every complete-GIF SHA-256 hash identical. A
  500-pair confirmation measured MakeEmoji **1.0055×**, photographic
  **0.9990×**, noise **1.0048×**, nearly-static **0.9944×**, tiny **1.0119×**,
  and one-megapixel **1.0060×** versus the retained build. The repeatable
  nearly-static regression made the layout trade unacceptable.
- Wider mixed-opaque histogram unrolls, an out-of-line fallback, and
  interleaved bin updates each improved selected fixtures but regressed at
  least one disjoint-palette, nearly-static, photographic, or tiny control.

These are diagnostic A/B results, not replacements for the clean committed
40-process corpus receipt above. Candidate and baseline output hashes were
required to match before any timing was considered.

## Fused literal-mapping A/B

The 3.0.15 encoder maps two independent eight-pixel groups before writing
either literal-LZW result. This preserves the existing code stream and output
bytes while exposing more independent palette-table lookups and halving loop
control over each full block's remaining 216 literals.

Against the 3.0.14 SIMD Wasm, two separate 100-pair fresh-process runs after
64 MiB cache eviction measured **1.0511×** and **1.0592× faster inside Wasm**
on transparency. Two 60-pair one-megapixel runs measured **1.0162×** and
**1.0194× faster inside Wasm**. Two 100-pair MakeEmoji runs remained slightly
positive at **1.0041×** and **1.0088×**; photo, noise, and gradient controls
were neutral. Every comparison emitted the same complete-GIF SHA-256 hash.

The profiler worker accepts `PROFILE_REPEAT` so a sampling profiler can collect
enough stacks to identify hot native functions. That switch is diagnostic only:
the default corpus and every A/B result above still time one user-input encode
per fresh process.

## Selective post-link optimization A/B

The quality-only Wasm build now runs a second global-use analysis and
optimizing-inlining pass after the normal `-O3` pass. The build keeps the large
high-resolution quantizer and its planner kernels out of that second inlining
step; applying the same pass without those exclusions made the one-megapixel
case slower.

Against the 3.0.15 SIMD Wasm, 40 paired fresh-process comparisons improved the
complete MakeEmoji encode **1.0784×**, photographic content **1.0568×**,
nearly-static animation **1.1668×**, pixel art **1.1295×**, and transparency
**1.0455×**. The one-megapixel result was neutral at **0.9963×**, and the other
controls stayed within 1.2% of baseline. Every fixture emitted the exact same
complete-GIF SHA-256 hash before and after the compiler-only change.

## Wider SIMD palette search A/B

The current SIMD encoder searches 16 palette colors per loop through four
independent vector accumulators, then reduces those accumulators once after the
scan. Fully opaque spans inside otherwise mixed-alpha images also issue two
branch-free histogram updates per packed pixel pair instead of first testing
whether both pixels share a bin. Neither change alters the palette, indexed
pixels, LZW stream, or complete GIF bytes.

Against the preceding clean SIMD Wasm, 240 paired fresh MakeEmoji processes
after 64 MiB cache eviction measured **1.1584× faster inside Wasm** and
**1.1494× faster end to end** (0.776 ms to 0.675 ms). A separate sweep covered
all other corpus fixtures in 80 paired processes each, plus 40 one-megapixel
pairs. No measured end-to-end regression exceeded 0.9%, and every baseline and
candidate pair emitted the same complete-GIF SHA-256 hash.

## Fixed dominant-palette scan A/B

The 3.0.16 SIMD encoder treats the dominant 255/256-color palette as one fixed
256-entry table. A 255-color table duplicates its final real color into the
unused lane; the packed distance-and-index comparison guarantees that duplicate
can never win a tie. The search processes two 16-color groups per loop and
reduces its winning lanes entirely in SIMD registers. The packed two-pixel
histogram update is also expanded directly instead of constructing and
iterating a temporary pair. These changes preserve the selected palette,
indexed pixels, LZW stream, and complete GIF bytes.

Against the preceding clean SIMD Wasm, 160 paired fresh MakeEmoji processes
after 64 MiB cache eviction measured **1.1070× faster inside Wasm** and
**1.0931× faster end to end** (0.680 ms to 0.623 ms). A 240-pair direct run of
the more aggressively unrolled candidate improved MakeEmoji further but made
the disjoint-palette control **2.1% slower end to end**, so it was rejected.
The retained two-group loop held that control to **0.8%**, near process noise,
and every comparison emitted the same complete-GIF SHA-256 hash.

## Packed 16-bit palette search A/B

The 3.0.17 SIMD encoder stores each dominant-palette RGB channel in signed
16-bit lanes. RGB deltas fit exactly in that range; the encoder widens each
squared product to 32 bits before summing, so Euclidean distance and packed
distance-plus-index tie ordering are unchanged. Each vector load now supplies
eight palette candidates instead of four.

Against the clean 3.0.16 SIMD Wasm at the same fixed module path, 80 alternating
fresh, cache-evicted MakeEmoji pairs measured **1.0295× faster end to end**
(0.518 ms to 0.503 ms). Photographic input was neutral. Separate 120-pair
disjoint-palette and tiny controls measured **0.9981×** and **0.9995×**,
respectively. A four-group unroll was 2% slower on MakeEmoji and a one-group
loop measured **0.9996×** against the retained two-group loop, so both were
rejected. Every comparison emitted the same complete-GIF SHA-256 hash.

## Direct typed-frame copy A/B

The 3.0.18 JavaScript boundary copies an exact-size `Uint8Array` or
`Uint8ClampedArray` frame directly into the Wasm input arena. Earlier releases
created a temporary `subarray()` view for every independently allocated frame,
even though normal image-stitching inputs already have exactly the required
`width * height * 4` bytes. Oversized arrays still copy only the required
prefix. This changes neither validation nor the bytes presented to Wasm.

Against clean 3.0.17 at the same fixed module path, 480 alternating fresh,
cache-evicted MakeEmoji pairs measured **1.0231× faster end to end** (0.504 ms
to 0.491 ms). In 100-pair screens, photographic input improved **1.0155×**,
pixel art **1.0717×**, gradient **1.0207×**, noise **1.0262×**, transparency
**1.0469×**, disjoint palettes **1.0296×**, and tiny input **1.0256×** by paired
median. A 300-pair nearly-static repeat improved **1.0137×**. The
one-megapixel control was neutral: its separate medians improved **1.0067×**
while its paired median measured **0.9934×**. Every comparison emitted the
same complete-GIF SHA-256 hash.

Destination-view caching, validation/copy fusion, offset accumulation, and a
two-frame unroll measured neutral or regressed on repeat, so none are retained.

## Runtime preparation and cold-cache check (historical)

The fixed mixed-alpha preparation now runs four times during explicit startup.
Against the same Wasm with one call, 100 paired fresh processes after 64 MiB
cache eviction measured **1.0921×** faster MakeEmoji, **1.1754×** transparency,
**1.0205×** gradient, and **1.0106×** noise inside Wasm. Photographic and large
inputs were neutral, every complete-GIF SHA-256 hash matched, and the one-time
initialization cost increased by about 1.6 ms. The profiler exposes both mixed
and split-pair iteration counts so this V8 tier boundary remains reproducible.

One fixed pair-coherent opaque encode now prepares the existing split-pair
histogram loop before the existing mixed-alpha preparation restores its shared
hot state. Against the same Wasm bytes without that call, 300 paired fresh
photographic processes measured **1.2979× faster inside Wasm** and **1.2034×
faster end to end** (0.315 ms to 0.257 ms). MakeEmoji improved **1.0226×**;
500-pair noise and 300-pair transparency controls were neutral. Every pair
emitted the same complete-GIF SHA-256 hash. Initialization increased by about
2.5 ms and remains outside the timed boundary.

The current dominant-palette channel layout was also measured directly against
the previous clean SIMD Wasm. Across 240 paired, fresh, cache-evicted
MakeEmoji processes, it is **1.0772× faster inside Wasm** and **1.0693× faster
end to end** (0.565 ms to 0.530 ms), with the same complete-GIF SHA-256 hash.

Explicit initialization performs fixed synthetic encodes to compile and tier
the actual JavaScript and Wasm paths before the app's first user encode. The
inputs are constants in the library; they are not derived from the benchmark
fixture or any user image. Initialization does not build a source-keyed palette
or output cache. The current initialization also exercises the independently
allocated frame-array path with one fixed two-pixel animation. Across 20 fresh,
cache-evicted MakeEmoji processes, that final preparation reduces the first
separate-frame encode from 0.713 ms to 0.604 ms, a **1.180×** end-to-end gain
with identical GIF bytes.

The earlier committed preparation profiler isolates the SIMD palette-planner
work that preceded this separate-frame change. Its receipt touched one byte per
cache line in a 64 MiB unrelated-memory arena after initialization and before
timing either implementation. The current profiler fills the entire arena and
yields one event-loop turn before timing so future diagnostics match the corpus
boundary more closely. Against
the clean 3.0.11 encoder and with the same source-independent preparation on
both sides, 180 fresh MakeEmoji pairs measured **1.1349×** faster inside Wasm
and **1.1272×** faster end to end.
The baseline and candidate emitted the same SHA-256 hash. A separate 220-pair
transparent single-merge screen was neutral inside Wasm and **1.0523×** faster
end to end, also with identical bytes. Raw medians, paired ratios, and hashes
are in
[`benchmarks/runtime-preparation.json`](benchmarks/runtime-preparation.json).

## Independent correctness checks

```bash
npm run test:conformance:independent
npm run test:conformance:browsers
npm run test:bundled-browser
npm run fuzz:smoke
```

The independent tests use ten animations and two extra compression inputs.
They compare scalar and SIMD output for global palettes, nearest colors and
local palettes. They also compare the decoded pixels in both compression modes.
The decoders are omggif and Sharp/libvips. The browser tests use both global
and local palettes. Chromium,
Firefox, and WebKit display the first frame. Engines with WebCodecs
`ImageDecoder` also decode every frame. In this run, Chromium and Firefox
supported this check. The Vite test runs both package entry points in
Chromium in development and production.

The property tests generate 200 indexed and RGBA animations. Local fuzz tests
run 500 cases per target. CI tests Node.js 20 and 22 on Linux and Node.js 22
on macOS and Windows. The weekly fuzz test runs each target for 15 minutes.

## Browser encoder race

```bash
npm run bench:race
```

This comparison uses the same eight real 128×128 MakeEmoji RGBA frames and an
alpha threshold of 179. Package code, the fixture fetch, and wtfgif's one-time
initialization happen before the clock. The timed boundary includes
palette creation, pixel mapping, GIF compression, and final byte assembly.

Each sample is the first and only encode in a fresh, cross-origin-isolated
Chrome process and fresh browser profile. During untimed initialization,
wtfgif reserves its generic input arena and runs the same fixed synthetic
runtime preparation described above. The harness creates wtfgif's eight
independent frame arrays, fills 64 MiB of unrelated memory, and waits one
`requestAnimationFrame` without touching encoder code or fixture pixels. It
then copies the frames into Wasm and performs all palette, mapping, compression,
and assembly work after the clock starts. There are no fixture-derived warmups,
image-derived retained state, or results reused between samples. The test rotates the
order of the seven configurations. It runs 15 processes per configuration.

<!-- benchmark:browser-receipt:start -->
The timer measures the public API call until the GIF is ready. The gif.js and
gif.js.optimized APIs create workers when `render()` begins, so worker creation
is inside their timed jobs. The README chart uses bar length for median encode
time. It marks 100× wtfgif latency with a dashed reference line. It also gives
each encoder's emitted GIF size, relative slowdown, PSNR, and alpha agreement.

| Implementation | Version | Median | Slower than wtfgif fastest | Bytes | PSNR | Alpha match |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **wtfgif fastest** | 3.4.0 | **0.705 ms** | — | 74,914 | 34.12 dB | 100% |
| **wtfgif smallest** | 3.4.0 | **1.245 ms** | — | 41,422 | 34.12 dB | 100% |
| gif.js | 0.2.0 | 85.915 ms | **121.87×** | 80,869 | 33.08 dB | 99.78% |
| gif.js.optimized | 1.0.1 | 99.085 ms | **140.55×** | 80,304 | 32.20 dB | 99.76% |
| modern-gif | 2.1.0 | 121.475 ms | **172.30×** | 43,114 | 32.65 dB | 100% |
| gifenc | 1.0.3 | 133.860 ms | **189.87×** | 39,101 | 34.54 dB | 100% |
| image-q + omggif | 2.1.2 + 1.0.10 | 158.600 ms | **224.96×** | 38,339 | 31.47 dB | 100% |

The test used Google Chrome 159.0.8154.108 on an Apple M3 Pro.
The browser receipt records wtfgif 3.4.0 at clean commit
`641e25d13fc0a5ad74b2600522ac50bb50f91419`, together with the package-lock
hash and complete runtime environment. wtfgif's median is 0.705 ms.

Every output must parse as an 8-frame 128×128 animation with exact 100 ms
delays and an infinite loop. The validator composites all frames,
measures RGB PSNR on source-opaque pixels, and measures binary alpha agreement
over every pixel. Raw timings and interquartile values are committed in
[`benchmarks/encoder-race.json`](benchmarks/encoder-race.json). The README chart
comes from that receipt through `scripts/bench/render-encoder-race-chart.mjs`.
<!-- benchmark:browser-receipt:end -->

Use the following command to update all three charts.

```bash
npm run bench:charts
```

Each adapter uses the following settings.

- wtfgif, modern-gif, gifenc, and image-q + omggif build one adaptive palette
  across all eight frames. gifenc uses its higher-quality RGB565 mode.
- gif.js and gif.js.optimized use their highest-quality `quality: 1` setting,
  two workers, and their normal per-frame NeuQuant palettes. Their public API
  spawns workers from `render()`, so worker creation is part of their timed job.
- GIF has one-bit transparency. wtfgif, gifenc, modern-gif, and the omggif
  pipeline apply the same threshold exactly. gif.js and gif.js.optimized only
  expose color key transparency. The test uses a reserved color and measures
  the resulting alpha errors.
- gifenc and modern-gif ignore typed-array byte offsets internally. The adapter
  therefore copies each contiguous fixture frame into its own correctly sized
  view inside the timed boundary. This preserves correct pixels instead of
  giving either package a broken-but-fast result.

The raw gif.js outputs contain their package's normal zero padding after the
GIF trailer. The benchmark reports those bytes as emitted and validates them
with omggif, which accepts that widely tolerated padding.

## Earlier single-workload measurements

These retained release-3.0.6 receipts document narrower throughput, stress,
indexed-input, and decode contracts. They are historical context, not the
current 10-fixture headline result above.

The committed workload is eight real images from MakeEmoji. Each image was
aspect-fitted into a transparent 128×128 canvas, then stored as one contiguous
RGBA fixture at `test/rgba/makeemoji-128x128x8.rgba`.

The clock starts with that RGBA buffer. Both implementations must create a
palette, map every source pixel, and compress every frame. File loading, image
decoding, resizing, WebAssembly initialization, warmup, validation, and quality
measurement are outside timed samples.

Results below are medians from 200 samples after 30 timed-loop warmups on an
Apple M3 Pro with Node.js 22.23.2, measured on release 3.0.6.

| Implementation | Median | Speedup | Bytes | PSNR |
| --- | ---: | ---: | ---: | ---: |
| image-q rgbquant + omggif balanced LZW | 94.900 ms | 1.00× | 39,350 | 31.84 dB |
| wtfgif quality/global + literal LZW | 0.330 ms | **287.47×** | 149,689 | 34.12 dB |

This is one practical adaptive global-palette pipeline. The implementations do
not choose identical pixels, so the table reports source-relative PSNR and
output bytes alongside speed. The wtfgif palette is higher quality on this
fixture while remaining 287.47× faster. Literal LZW is lossless for the
indexed pixels, so the speedup does not come from lowering GIF pixel quality.

The quality path keeps exact source colors when a small palette is sufficient.
Its low-resolution first-encode path uses a weighted 4-bit-per-channel
histogram for ordinary photo-like, noisy, and smooth inputs. Occupied coarse
cells map directly when they fit the GIF palette; a one-cell overflow uses a
targeted weighted merge, while other dense inputs use the general adaptive
planner. Larger inputs can use a finer histogram. These are internal
input-dependent optimizations, not user-selectable quality levels, and none
reuse a prior source or palette.

For ordinary-sized inputs (up to one million pixels), the alpha check is
fused into that histogram pass. Multi-megapixel inputs use a separate tight
alpha preflight because it is faster than branching on transparency during
scattered histogram updates.

The same source with every pixel treated as opaque (`BENCH_ALPHA_THRESHOLD=0`)
took 109.245 ms for image-q + omggif and 0.383 ms for wtfgif: **285.36×**.
wtfgif measured 33.91 dB versus 32.44 dB for the baseline. This is the normal
full-color, no-transparent-pixels case.

In a separate 10-sample run after three timed-loop warmups, the larger stress
workload (ten synthetic 512×512 RGBA frames) measured
6,465.213 ms for image-q + omggif and 4.075 ms for wtfgif: **1586.44×**,
with 2,973,381 output bytes and 26.19 dB PSNR versus 24.26 dB for the
baseline. This is still arbitrary RGBA input: the palette is unknown, every
pixel is scanned, and every indexed pixel is emitted into a valid GIF.
The 1586.44× ratio is a workload-size effect, not a cache shortcut: both sides
read all 2,621,440 source pixels, while wtfgif keeps its histogram, parent-cell
lookup, and literal writer linear in the input size.

For the no-warmup, first-real-encode contract:

```bash
BENCH_ITERATIONS=500 BENCH_INITIALIZED_FIRST=1 BENCH_PHASES=1 npm run bench:rgba:cold:encode
```

That run starts a fresh Node process for every sample, initializes Wasm, and
then times exactly one real encode with no warmup. Across 500 processes the
median was 127.979 ms for image-q + omggif versus 1.257 ms for wtfgif
(**101.83×**). That historical run predated the current fixed synthetic code
preparation; it retained no source pixel, palette, or output result in
initialization. The parent-observed wall clock, which also
includes launching and shutting down Node, was 171.766 ms versus 29.610 ms
(**5.80×**). Median wtfgif phases were 0.212 ms to load the fixture, 0.430 ms
to import the package, 0.893 ms to initialize Wasm, and 1.257 ms for the first
encode.

Run the optional larger synthetic stress workload with:

```bash
npm run bench:rgba:stress
```

For a stress-only receipt, add `BENCH_COLD_RGBA_FIXTURE=stress`. Across five
fresh processes, the first encode after initialization took 6,409.521 ms with
image-q + omggif and 8.668 ms with wtfgif: **739.45×**. The complete process
wall clock was 6,491.454 ms versus 60.287 ms: **107.68×**. The wtfgif output
remains 2,973,381 bytes at 26.19 dB PSNR. The large image-q allocation makes this
workload noisy, so use several samples and report the median.

## Specialized: already-indexed frames

```bash
BENCH_ITERATIONS=100 BENCH_WARMUP_ITERATIONS=10 BENCH_TARGET_SAMPLE_MS=5 \
BENCH_COLOR_COUNTS=2,4,8,16,32,64,128,256 npm run bench:encode
```

This is the direct `GifWriter` contract: 12 full 128×128 frames, a normal
256-color global palette, and typed output. wtfgif always uses literal LZW.

| Implementation | Median | Bytes |
| --- | ---: | ---: |
| omggif | 15.827 ms | 163,797 |
| wtfgif | 0.083 ms | 224,001 |
| **Speedup** | **190.56×** | **1.37× baseline** |

Both outputs are decoded before timing and must produce exactly the same RGBA
pixels. This is a real 100× result, but it applies only after palette creation
and pixel indexing have already happened.

The same typed-output sweep across 2, 4, 8, 16, 32, 64, 128, and 256-color
palettes measured a minimum of **157.57×** (2 colors) and a geometric mean of
**262.84×** in the latest 100-sample receipt. Palettes through 64 colors use
the fixed-width 8-bit literal writer; all output still decodes to the same
indexed pixels, though the packed stream can be smaller.

## Decode

```bash
BENCH_ITERATIONS=50 BENCH_WARMUP_ITERATIONS=8 BENCH_TARGET_SAMPLE_MS=5 npm run bench:decode
```

Reader construction, GIF parsing, and decoding every composited RGBA frame are
inside each sample. One caller-owned RGBA buffer is reused, matching ordinary
omggif usage. Every final byte must match omggif before timing.

| Fixture | Shape | omggif | wtfgif | Speedup |
| --- | ---: | ---: | ---: | ---: |
| GIGACHAD | 198 × 128×128 | 29.504 ms | 14.748 ms | **2.00×** |
| tenor | 16 × 498×498 | 34.488 ms | 6.607 ms | **5.22×** |

The latest all-fixture sweep ranged from **1.03×** on the tiny Clap fixture to
**5.22×** on tenor, with a **2.68× geometric mean**. Every decoded
byte was still checked for composited RGBA parity. For 8+ frame animations,
medium rectangles use the initialized reusable Wasm blitter after the reader
has a clear animation-shaped access pattern. Single-frame and sub-512-pixel
reads stay on JavaScript.

For large canvases with partial transparent rectangles, the drop-in reader can
decode only the frame rectangle into Wasm scratch storage and overlay it onto
the caller's canvas. This avoids copying the full canvas through Wasm on every
frame while preserving RGBA/BGRA pixels exactly; the path is covered by the
large-partial-frame parity test in `test/index.test.ts`.

Prepared Wasm playback keeps full-frame and delta streams in Wasm-owned
scratch views until `dispose()`, avoiding a second whole-animation copy through
the wasm-bindgen return layer. This changes storage ownership, not pixels; the
same parity tests cover RGBA and BGRA output.

The one-off `decodeGifFramesRgba` API has an additional direct-output path for
animations whose frames are all full-canvas and opaque. On the same tenor GIF,
20 fresh-process samples measured 40.699 ms for omggif versus 1.430 ms for
wtfgif (**28.45×**).
That optimization does not change the drop-in reader's frame-by-frame contract.

The old process-startup diagnostic remains available as `npm run bench:cold`.
It measures a different contract and is intentionally not the headline race.

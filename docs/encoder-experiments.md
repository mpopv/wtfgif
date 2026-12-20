# Encoder changes since 3.4.0

Generation time has priority over startup time. Call `initializeWasmGlobally()`
once before the first request. The encoder prepares both compression methods.
The two options that require more work per pixel are off by default.

## Five separate tests

Each test started from 3.4.0 and changed one part of the encoder.
The reference was the published npm package. The test used the same input
and palette mode for both builds.

The table shows medians for the eight 128×128 MakeEmoji frames.
Times are in milliseconds. The first encode starts after initialization.
The repeat time measures later calls in the same process.

| Change | GIF bytes, before → after | First encode, before → after | Repeat, before → after | Decision |
| --- | ---: | ---: | ---: | --- |
| Local palette compression | 143,536 → 50,374 | 2.540 → 3.607 | 0.585 → 1.290 | Optional |
| Nearest palette color | 41,422 → 42,020 | 1.240 → 3.254 | 1.039 → 2.370 | Optional |
| Stop dictionary compression early | 41,422 → 41,422 | 1.240 → 1.243 | 1.039 → 1.047 | Keep the test at dictionary resets |
| Frame layout | 41,422 → 41,151 | 1.240 → 1.646 | 1.039 → 1.082 | Keep with full preparation |
| Quick startup | 41,422 → 41,422 | 1.240 → 1.452 | 1.039 → 1.054 | Remove |

Across the ten standard animations, the geometric means of the per-input
ratios give the changes below. A positive time change means slower generation.
The two extra test animations do not affect these results.

| Change in isolation | GIF size | First encode time | Repeat time |
| --- | ---: | ---: | ---: |
| Local palette compression | −67.9% | +43.8% | +114.0% |
| Nearest palette color | +0.8% | +71.8% | +47.2% |
| Stop dictionary compression early | 0% | +1.5% | +1.6% |
| Frame layout | −0.2% | +28.1% | +11.1% |
| Quick startup | 0% | +42.1% | +5.1% |

### Local palettes

Use `{ paletteMode: "local", mode: "smallest" }` in `wtfgif` to compare
dictionary compression with literal codes for each image. The smaller file
kept the same pixels and the same MakeEmoji RGB PSNR of 38.28 dB.
The default local mode uses literal codes.

The decoder tests also found black pixels after opaque local frames in
Sharp. Opaque local frames now restore the previous canvas. Frames with
a transparent palette entry clear the canvas.

### Nearest colors

Use `{ mapping: "nearest" }` with a global WebAssembly palette.
The encoder selects the nearest RGB color for each opaque pixel.
This improved RGB PSNR and SSIM on six inputs. Four inputs were already
lossless. On MakeEmoji, PSNR increased from 34.118 to 34.633 dB. SSIM
increased from 0.97571 to 0.97941. All comparisons use SSIM.js 5.0.1.
Earlier reports used a different SSIM version.

### Dictionary compression

If the bytes already written exceed the size of the complete literal stream,
the dictionary stream cannot win. The encoder checks this limit when it resets
a full dictionary. A check at every code width change cost more time.

A separate test used uniform noise with 256 colors. Across 31 fresh processes,
the median first encode fell from 3.113 to 2.777 ms. The repeat time fell from
2.282 to 2.004 ms. Both files contained the same 298,129 bytes.

### Frame layout

The encoder can omit transparent borders. It can also restore the canvas
when an image returns after a temporary change. A blinking overlay went
from 48,692 to 19,980 bytes. The first encode took 0.844 ms instead of
0.870 ms. This test used a patterned background. It shows the benefit
for this type of animation.

The MakeEmoji file still exceeds the 38,339 bytes from image-q plus omggif.
Its global palette gives 34.12 dB, compared with 31.47 dB for image-q.

### Startup

Quick startup cut initialization time from 22.222 to 6.753 ms on MakeEmoji.
It increased generation time. Skipping preparation also slowed repeated
encodes. The retained code prepares the dictionary with a full animation
and exercises the frame copy loop with small fixed images.
The test compared 1, 16 and 64 calls. Sixteen gave the best repeat times
in both compression modes on the six test inputs.

## Method

Tests ran on an Apple M3 Pro with Node.js 22.23.4 and WebAssembly SIMD.
The separate tests used 25 processes per build for MakeEmoji and 11 for
each other input. The order rotated and reversed between runs.
Each fresh process loaded one build. It prepared one RGBA array per frame,
then timed import and initialization. It filled 64 MiB of unrelated memory
and waited one event loop turn before the first encode. The alpha threshold
was 179. All animations looped continuously.

After the first encode, the test ran three more calls. It then measured
seven calls and took their median. The table reports the median of those
process results. Total time is the median of the sums in each process.
It excludes process launch, input preparation and cache eviction.

The test checked dimensions, frame count, timing, loop count and binary
transparency. It compared the decoded pixels with the reference and checked
the output hash for repeatability. Each new palette option has its own
quality measurements. The time differences are local measurements.
Small differences can change between runs.

# Encoder changes since 3.4.0

Call `initializeWasmGlobally()` once before the first request. It prepares
both compression methods. The encoder uses more time at startup to reduce
generation time. The two new palette options are off by default.

## Results for 3.5.0

These tests compare commit `aeb1876` with the published package
`wtfgif@3.4.0`. Each time is the median for one input. The first encode
starts after initialization. For the table, divide each 3.5.0 result by
its 3.4.0 result. Take the geometric mean of the ten standard input ratios.
A negative change means a smaller file or less time.

| Entry point and mode | GIF size | First encode time | Repeat time | Initialization time |
| --- | ---: | ---: | ---: | ---: |
| `wtfgif/encode`, default | −0.28% | −20.6% | −22.1% | +6.6% |
| `wtfgif/encode`, fastest | −0.30% | −9.1% | −6.8% | +6.6% |
| `wtfgif`, global default | −0.28% | −64.4% | −28.9% | +508.6% |
| `wtfgif`, local default | 0% | −74.8% | −30.1% | +511.0% |
| `wtfgif/encode`, nearest | +0.51% | +50.3% | +20.8% | +6.3% |
| `wtfgif`, local smallest | −67.85% | −58.5% | +33.5% | +511.6% |

The first four modes kept all displayed pixels, frame delays and loop counts.
The last two rows compare the new options with the 3.4.0 defaults. Nearest
mapping reduced RGB error on the inputs that needed quantization.
Local compression reduced file size. Both options can increase the time
for later calls.

For `wtfgif/encode`, the 95% intervals for the change in default generation
time were −21.18% to −19.55% on the first call and −22.72% to −21.69%
on repeat calls. For fastest mode, the intervals were
−9.82% to −8.10% and −7.33% to −6.18%, respectively.
Each interval uses 4,000 bootstrap samples. Each sample draws process pairs
with replacement within each input. The intervals describe the variation
on this machine for these inputs.

### MakeEmoji results

Each cell gives the 3.4.0 result and the 3.5.0 result. Times are in milliseconds.

| Entry point and mode | Initialization | First encode | Repeat | GIF bytes | RGB PSNR, dB |
| --- | ---: | ---: | ---: | ---: | ---: |
| `wtfgif/encode`, default | 20.845 → 22.229 | 1.205 → 1.026 | 0.983 → 0.757 | 41,422 → 41,151 | 34.12 → 34.12 |
| `wtfgif/encode`, fastest | 20.793 → 22.121 | 0.600 → 0.568 | 0.400 → 0.376 | 74,914 → 74,328 | 34.12 → 34.12 |
| `wtfgif`, global default | 3.618 → 22.076 | 2.726 → 1.135 | 1.040 → 0.799 | 41,422 → 41,151 | 34.12 → 34.12 |
| `wtfgif`, local default | 3.594 → 22.103 | 2.484 → 0.933 | 0.573 → 0.454 | 143,536 → 143,536 | 38.28 → 38.28 |
| `wtfgif/encode`, nearest | 20.845 → 22.202 | 1.205 → 3.037 | 0.983 → 2.105 | 41,422 → 41,722 | 34.12 → 34.63 |
| `wtfgif`, local smallest | 3.594 → 22.078 | 2.484 → 1.574 | 0.573 → 0.994 | 143,536 → 50,374 | 38.28 → 38.28 |

In the full package, the encoder reserves 4 MiB for input and prepares
the global and local palette paths. The median time to load, initialize
and encode the first MakeEmoji GIF in default mode changed as follows.

- `wtfgif` took 6.358 → 23.241 ms.
- `wtfgif/encode` took 22.089 → 23.268 ms.

### Default mode on each input

The last two inputs test compression separately. They do not affect the mean.
The times are in milliseconds for `wtfgif/encode`.

| Input | GIF bytes | First encode | Repeat |
| --- | ---: | ---: | ---: |
| makeemoji-real | 41,422 → 41,151 | 1.205 → 1.026 | 0.983 → 0.757 |
| photographic | 56,267 → 56,267 | 0.984 → 0.812 | 0.830 → 0.606 |
| pixel-art | 1,263 → 1,263 | 0.152 → 0.129 | 0.097 → 0.093 |
| gradient | 27,744 → 27,744 | 1.481 → 1.137 | 1.121 → 0.771 |
| noise | 126,386 → 126,386 | 1.080 → 0.774 | 0.916 → 0.585 |
| transparency | 14,265 → 14,108 | 0.629 → 0.418 | 0.365 → 0.258 |
| disjoint-palettes | 17,449 → 17,268 | 0.831 → 0.614 | 0.521 → 0.424 |
| nearly-static | 1,393 → 1,393 | 0.275 → 0.234 | 0.177 → 0.153 |
| tiny | 2,061 → 2,061 | 0.068 → 0.061 | 0.039 → 0.034 |
| large | 613,784 → 613,784 | 9.799 → 7.953 | 9.450 → 7.543 |
| uniform-noise | 298,129 → 298,129 | 3.120 → 1.899 | 2.241 → 1.723 |
| blinking-overlay | 48,692 → 19,762 | 0.861 → 0.447 | 0.512 → 0.387 |

### Extra tests for gradients and large images

An earlier build took more time on two inputs. Each test below used 301
groups of three fresh processes. Each group ran 3.4.0, the build at
`0c21d45` and the final build. The table compares 3.5.0 with 3.4.0.

| Mode | Input | First call | 95% interval | Repeat | 95% interval |
| --- | --- | ---: | ---: | ---: | ---: |
| `wtfgif/encode`, fastest | gradient | −2.90% | −3.64% to −2.35% | −5.82% | −6.40% to −5.52% |
| `wtfgif`, local default | large | −37.17% | −37.42% to −36.80% | −3.71% | −3.96% to −3.25% |

See `gradientCheck` and `largeLocal` in the [comparison data](encoder-comparison.json).

### Repeat calls on 12 repository GIFs

This test used all 12 files in [test/gifs](../test/gifs). It used the
`wtfgif/encode` module. The test decoded each file before it started
the timer. Both versions used the same frames, delays and alpha threshold.
After three preparation rounds, the test alternated the order for 51
timed rounds. File sizes are sums. The last column gives the geometric
mean of the 12 ratios of median encode times.

| Mode | Total bytes in 3.4.0 | Total bytes in 3.5.0 | Repeat time |
| --- | ---: | ---: | ---: |
| Default | 9,554,821 | 9,549,429 | −31.61% |
| Fastest | 18,393,449 | 18,376,108 | −33.87% |

The `repositoryGifs` section of the [data](encoder-comparison.json)
gives times in microseconds. Each pair lists 3.4.0 first. The file
hashes identify the GIFs in this test. These files do not affect the
ten-input averages above.

### Exact color checks

Two inputs took more time in an earlier build. For each input, I ran
101 more pairs of fresh processes. In fastest mode, the first call on
uniform noise changed from 1.492 ms to 0.777 ms. In the full package with local
palettes, repeat time on the photographic input changed from
0.617 ms to 0.304 ms. See `sharedNoise` and `sharedPhoto` in the comparison data.

### Fresh process with no preparation before the timer

This test used fastest mode and one continuous RGBA buffer. Each entry
used 21 fresh processes with the same eight MakeEmoji frames. The timer
started before the input file read. It included import, initialization
and encoding. Wall time also included process launch and exit.
Times are medians in milliseconds.

| Entry point | Encode, 3.4.0 → 3.5.0 | Total, 3.4.0 → 3.5.0 | Wall time, 3.4.0 → 3.5.0 |
| --- | ---: | ---: | ---: |
| `wtfgif/encode` | 0.593 → 0.571 | 21.426 → 22.787 | 50.875 → 52.212 |
| `wtfgif` | 2.003 → 0.606 | 5.386 → 22.455 | 34.805 → 51.877 |

In fastest mode, the MakeEmoji file size decreased from 74,914 to 74,328 bytes.
Both package entry points gave the same file size. The same test with
image-q 4.0.0 and omggif 1.0.10 took 202.308 ms. It took 235.301 ms with
process launch and exit. Its GIF contained 38,339 bytes. The `cold` section
of the [comparison data](encoder-comparison.json) contains these samples.

### Additional changes after the five tests

The full LZW dictionary now checks a direct table before the hash table.
Each prefix has 16 slots. This uses 256 KiB and one extra word of reusable
memory. When an image uses only low palette indices, its codes can start
at a smaller width. The dictionary still resets at the same positions.

Both exact color scans now use 8,192 slots to find up to 256 colors.
This uses 30 KiB of extra memory. A synthetic animation with 256 colors
prepares the full lookup before the first request.
The hash uses all three color channels. The encoder checks the full color
before it reuses an index. It writes that index directly into the buffer.

The encoder writes the complete end code if the last data code increases
the code width. In one test with 127 colors, this increased the output
from 567 to 568 bytes. A decoder can display the image even when the
final bit is missing. The test checks the data block itself.

If the previous image clears all visible pixels, the encoder measures
only the visible bounds of the next image. It skips the transparent fill.
If opposite corners both change, the rectangle must span the canvas.
The encoder can then skip the row scan.

This shortcut also skipped the crop operation during initialization.
It increased the time for the first pixel art GIF. The last sample now
keeps its right quarter fixed. This prepares the crop and fill operations
without an extra call. The encoder uses only synthetic data for this step.

WebAssembly can grow its memory during initialization. Each new
preparation image now uses the current memory buffer. This prepares the
color grid code before the first request, even if the buffer changes.

The encoder keeps the code count when it compares two widths for runs
of the same color. Each run needs at least one code. If the wider codes
cannot improve the current size even with one code per run, the encoder
skips that count. It writes the selected width without a second search.

For each run, the encoder keeps the longest available length in a local
variable. The table stores the codes for short runs of different colors
close together. The SIMD code writes two groups of four palette indices.
It no longer combines them into a single 64-bit value.

To find the color for each pixel, the encoder takes the high four bits
from each RGB channel in the four-bit lookup table. One multiplication
puts these bits in order. This works for one pixel or four pixels in
parallel. The table and the selected colors stay the same.

The first test of commit `fe1a1f2` showed a small increase in repeat
time for a blinking overlay in fastest mode. A second test with 101
process pairs measured an increase of 0.82%. Both compression modes
now use the same rules for transparent margins and temporary overlays.
For an A/B/A sequence, the middle image can restore the previous canvas.
The last image then needs only one pixel to keep its delay. The overlay
test in fastest mode changed from 48,692 to 19,980 bytes. Its median repeat
time changed from 0.272 ms to 0.261 ms.

The [earlier comparison](https://github.com/mpopv/wtfgif/blob/e9b6233b9b2cbe956c13c49445144ce7ebb45d95/docs/encoder-experiments.md)
shows the results before these changes.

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

### Encoder file sizes

The table gives the change in bytes for the Node.js SIMD WebAssembly file
and its JavaScript entry point. The figures exclude source maps and the
WebAssembly loader. The two selected builds include all retained changes.

| Change | Entry point | WebAssembly bytes | JavaScript bytes |
| --- | --- | ---: | ---: |
| Local palette compression | `wtfgif` | +10,202 | +164 |
| Nearest palette color | `wtfgif/encode` | +3,944 | +307 |
| Stop dictionary compression early | `wtfgif/encode` | +160 | 0 |
| Frame layout | `wtfgif/encode` | +2,746 | 0 |
| Quick startup | `wtfgif/encode` | 0 | +568 |
| Selected build | `wtfgif/encode` | +789 | +486 |
| Selected build | `wtfgif` | +14,128 | +3,653 |

The selected WebAssembly files contain 186,804 bytes for `wtfgif/encode`
and 359,508 bytes for `wtfgif`. Each test records SHA-256 hashes of the
WebAssembly and JavaScript files.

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

## Data and reproduction

The [separate tests](encoder-experiments.json) include the local-only
preparation trial. In the two preparation tests, `current`, `more` and
`most` mean 1, 16 and 64 calls. The [3.5.0 data](encoder-comparison.json)
use 61 processes per build on MakeEmoji and 31 on each other input.
Each set includes a fresh 3.4.0 reference.
The [library comparison](../BENCHMARKS.md#speed-against-file-size) uses
a separate run of 40 processes per configuration.

To repeat the default comparison, run these commands from the repository root
with the selected source and its lockfile.

```sh
npm ci
npm run bench:build
work=$(mktemp -d)
npm install --prefix "$work" --ignore-scripts wtfgif@3.4.0
cat > "$work/builds.json" <<EOF
{
  "builds": {
    "base": { "dist": "$work/node_modules/wtfgif/dist" },
    "final": { "dist": "dist" },
    "nearest": { "dist": "dist", "options": { "mapping": "nearest" } }
  },
  "iterations": 31,
  "anchorIterations": 61
}
EOF
node scripts/bench/compare-builds.mjs "$work/builds.json" "$work/results.json"
```

Use `"entry": "index"` in each build for the full package. Use the
`options` from the matching test. To include the two special tests, set
`fixtures` to the list of input IDs, including `uniform-noise` and
`blinking-overlay`. Only the ten standard inputs contribute to the mean.

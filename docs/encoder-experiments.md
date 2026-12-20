# Encoder changes since 3.4.0

Generation time has priority over startup time. Call `initializeWasmGlobally()`
once before the first request. The encoder prepares both compression methods.
The two options that require more work per pixel are off by default.

## Results with the selected changes

The tables compare local commit `f10e1f8` with the published npm package
`wtfgif@3.4.0`. The first table gives each of ten animations the same weight.
For each input, divide the new measurement by the 3.4.0 measurement.
Take the geometric mean of these ratios. Subtract one and multiply by 100.
A negative number means a smaller file or less time.
The two special compression tests are separate.

| Entry point and mode | GIF size | First encode time | Repeat time | Initialization time |
| --- | ---: | ---: | ---: | ---: |
| `wtfgif/encode`, default | −0.2% | −1.2% | −3.9% | +8.3% |
| `wtfgif/encode`, fastest | 0% | +0.4% | −3.4% | +8.0% |
| `wtfgif`, global default | −0.2% | −57.6% | −16.0% | +531.4% |
| `wtfgif`, local default | 0% | −64.4% | −6.2% | +529.3% |
| `wtfgif/encode`, nearest | +0.6% | +70.1% | +39.5% | +8.6% |
| `wtfgif`, local smallest | −67.9% | −38.6% | +107.8% | +529.1% |

The first four rows kept all decoded pixels. Fastest mode in `wtfgif/encode`
also kept all GIF bytes. The last two rows compare an optional setting
with the corresponding global or local default in 3.4.0. Select nearest
colors for higher RGB quality. Select local compression for smaller files
with a separate palette per frame. Both settings cost time on repeat calls.

The change in first encode time for `wtfgif/encode` was too small to confirm.
The 95% intervals were −4.3% to +0.3% for the default and −2.7% to +3.7%
for fastest. Repeat time fell in both modes. The intervals were −4.7% to
−2.8% and −4.4% to −2.3%. These intervals use 3,000 bootstrap samples.
Each sample draws process pairs with replacement within each animation.
The intervals describe timing variation on this machine for these ten inputs.

### MakeEmoji results

Each cell gives the median for 3.4.0 and the median for the selected build.
Times are in milliseconds. The first encode time excludes initialization.

| Entry point and mode | Initialization | First encode | Repeat | GIF bytes | RGB PSNR, dB |
| --- | ---: | ---: | ---: | ---: | ---: |
| `wtfgif/encode`, default | 21.025 → 22.751 | 1.230 → 1.234 | 1.016 → 0.981 | 41,422 → 41,151 | 34.12 → 34.12 |
| `wtfgif/encode`, fastest | 21.921 → 23.497 | 0.629 → 0.620 | 0.410 → 0.403 | 74,914 → 74,914 | 34.12 → 34.12 |
| `wtfgif`, global default | 3.579 → 22.848 | 2.766 → 1.331 | 1.042 → 0.962 | 41,422 → 41,151 | 34.12 → 34.12 |
| `wtfgif`, local default | 3.749 → 23.863 | 2.567 → 1.094 | 0.598 → 0.551 | 143,536 → 143,536 | 38.28 → 38.28 |
| `wtfgif/encode`, nearest | 21.025 → 22.788 | 1.230 → 3.186 | 1.016 → 2.270 | 41,422 → 41,722 | 34.12 → 34.63 |
| `wtfgif`, local smallest | 3.749 → 23.590 | 2.567 → 1.856 | 0.598 → 1.277 | 143,536 → 50,374 | 38.28 → 38.28 |

The full package now reserves 4 MiB for input. Both entry points prepare
the global encoder with fixed images. The full package also prepares the
local encoder. This costs about 20 ms more at startup for the full package.
The median time to load, initialize and encode the first MakeEmoji GIF
increased from 6.347 to 24.231 ms for its default mode. For the smaller
`wtfgif/encode` entry point, this time increased from 22.276 to 24.029 ms.

Preparing only the local encoder increased repeat time by 6.9% on the
animation with disjoint palettes. With both encoders ready, repeat time
changed from 0.640 to 0.644 ms. The 95% interval for the change included
zero. First encode time fell from 1.870 to 1.111 ms. A second check on
the nearly static animation in fastest mode gave 0.178 to 0.170 ms for
the first encode. Both checks used 51 processes per build.

On uniform noise, the selected build cut repeat time from 2.304 to 2.009 ms
and kept every byte. On the blinking overlay, repeat time fell from 0.520
to 0.420 ms. The file was 59.0% smaller.

### Fresh process with no preparation before the timer

This separate test used fastest mode and one continuous RGBA buffer.
Each entry used 21 fresh processes with the same eight MakeEmoji frames.
The timer started before the process read the input file. It included
import, initialization and encoding. The wall time also included process
launch and exit. Times are medians in milliseconds.

| Entry point | Encode, 3.4.0 → selected | Total, 3.4.0 → selected | Wall time, 3.4.0 → selected |
| --- | ---: | ---: | ---: |
| `wtfgif/encode` | 0.608 → 0.611 | 23.116 → 23.729 | 53.878 → 55.172 |
| `wtfgif` | 2.036 → 0.646 | 5.503 → 24.283 | 36.856 → 54.950 |

All four outputs contained 74,914 bytes. The same test with image-q 4.0.0
and omggif 1.0.10 took 212.469 ms, or 248.933 ms with process launch and
exit. Its GIF contained 38,339 bytes. The `cold` section of the selected
build data contains the samples from `scripts/bench/cold-rgba-worker.mjs`.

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
| Selected build | `wtfgif/encode` | +6,854 | +278 |
| Selected build | `wtfgif` | +17,694 | +3,455 |

The selected WebAssembly files contain 192,869 bytes for `wtfgif/encode`
and 363,074 bytes for `wtfgif`. Each test records SHA-256 hashes of the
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
`most` mean 1, 16 and 64 calls. The [selected build](encoder-comparison.json)
uses 41 processes per build on MakeEmoji and 17 on each other input for
`wtfgif/encode`. The full package uses 25 and 11 for global palettes,
and 31 and 15 for local palettes. Each set includes a fresh 3.4.0 reference.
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
  "iterations": 17,
  "anchorIterations": 41
}
EOF
node scripts/bench/compare-builds.mjs "$work/builds.json" "$work/results.json"
```

Use `"entry": "index"` in each build for the full package. Use the
`options` from the matching test. To include the two special tests, set
`fixtures` to the list of input IDs, including `uniform-noise` and
`blinking-overlay`. Only the ten standard inputs contribute to the mean.

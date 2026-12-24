# GIF encoder tests for wtfgif 3.5.1

These tests use the published wtfgif 3.5.0 package as the reference.
Commit `17ad63b` keeps the same public API. [Detailed measurements](encoder-trials-3.5.1.json)
include the times for each input, the file sizes and the checks on the output.

A negative percentage means less time or fewer bytes. Each table gives the units.
The first encode starts after initialization. A repeat encode uses the same input again.

## Results for the ten standard animations

| Entry point and mode | First encode | Repeat encode | GIF size | Startup |
| --- | ---: | ---: | ---: | ---: |
| Encode-only, default | −13.31% | −13.40% | 0% | +35.41% |
| Encode-only, fastest | −9.24% | −7.90% | 0% | +35.37% |
| Full library, global default | −30.59% | −14.39% | 0% | +40.16% |
| Full library, global fastest | −22.52% | −5.36% | 0% | +40.34% |
| Encode-only, nearest colors | −33.47% | −12.69% | 0% | +35.47% |
| Encode-only, independent frames | −14.69% | −17.54% | 0% | +35.43% |
| Full library, local default | −31.00% | −36.11% | 0% | +40.16% |
| Full library, local smallest | −22.71% | −32.20% | 0% | +40.20% |

In the default encode-only test, the 95% interval was −13.95% to −12.54%
for the first encode and −13.77% to −12.93% for repeat encodes.
A second copy of 3.5.0 gave changes of +0.34% and
+0.08% in that test. Both copies had identical code.

The first development build included fixes and other internal changes.
It preceded the five experiments. Compared with that build, all five together gave
−5.66% for the first encode and −7.41% for repeat
encodes in the default encode-only test. The repeat time changed by
−5.82% in the full library with the default global palette.

## MakeEmoji input

This animation has eight 128×128 frames. Times are in milliseconds.

| Entry point and mode | First, 3.5.0 | First, 3.5.1 | Repeat, 3.5.0 | Repeat, 3.5.1 | GIF bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Encode-only, default | 0.943 | 0.939 | 0.690 | 0.682 | 41,151 |
| Encode-only, fastest | 0.517 | 0.510 | 0.342 | 0.340 | 74,328 |
| Full library, global default | 1.034 | 0.968 | 0.759 | 0.680 | 41,151 |
| Full library, global fastest | 0.580 | 0.518 | 0.359 | 0.355 | 74,328 |

## Tests of one change at a time

Each separate build starts with 3.5.0 and adds one change. These builds
use the startup code from 3.5.0. The last two columns show the effect
of the same change in the full set. Each comparison removes only that
change and keeps the new startup code. The times include all ten standard
inputs in the default mode of `wtfgif/encode`.

| Change | First alone | Repeat alone | GIF size alone | First in set | Repeat in set |
| --- | ---: | ---: | ---: | ---: | ---: |
| Reuse compressed frames | +0.21% | −0.54% | 0% | −1.06% | −1.60% |
| Stop counting runs early | +7.54% | −0.66% | 0% | −2.58% | −1.87% |
| Write predictable LZW codes | +8.20% | +0.87% | 0% | −2.83% | −1.17% |
| Find changes and clears together | +0.24% | −0.02% | 0% | −0.66% | −1.19% |
| Select Wasm loops and table layout | +2.67% | −0.18% | 0% | −2.93% | −5.75% |

The full library uses a different Wasm module. The table below shows
the same experiment for its global default mode. A positive value in
the last two columns means the version without that change ran faster.
The measurements include interactions between changes. Do not add the
percentages.

| Full library | First alone | Repeat alone | GIF size alone | First in set | Repeat in set |
| --- | ---: | ---: | ---: | ---: | ---: |
| Reuse compressed frames | −0.96% | −0.59% | 0% | +1.37% | +0.21% |
| Stop counting runs early | −0.22% | −1.53% | 0% | −0.85% | +0.63% |
| Write predictable LZW codes | −1.38% | −2.77% | 0% | −0.44% | −0.43% |
| Find changes and clears together | +0.78% | −0.44% | 0% | +1.88% | +3.78% |
| Select Wasm loops and table layout | +2.83% | +1.00% | 0% | −3.54% | −5.67% |

### Effect on program size

Each row shows the change in bytes when the test adds only that change
to 3.5.0. The sizes apply to the Node.js modules before compression.
The GIF size in the preceding table refers to the files the modules produce.
The JavaScript for the encode-only entry point stayed the same in all
five separate tests.

| Change | Encode-only Wasm SIMD | Full Wasm SIMD | Full JavaScript |
| --- | ---: | ---: | ---: |
| Reuse compressed frames | +1,015 | +2,408 | 0 |
| Stop counting runs early | +2,806 | +2,811 | 0 |
| Write predictable LZW codes | +735 | +769 | +322 |
| Find changes and clears together | +478 | +505 | +1,209 |
| Select Wasm loops and table layout | −13,362 | −12,770 | 0 |

### Effect on specific inputs

The tests below concentrate on the inputs that each change can affect.
The first three numeric columns compare one change with 3.5.0.
The last column compares the complete build with a build that omits the change.

| Change | Inputs | First alone | Repeat alone | GIF size alone | Repeat in set |
| --- | --- | ---: | ---: | ---: | ---: |
| Reuse compressed frames | Local palettes, repeated motion | −25.63% | −31.10% | 0% | −23.30% |
| Reuse compressed frames | Independent frames | −30.30% | −42.62% | 0% | −30.43% |
| Reuse compressed frames | Temporary overlays and repeats | +2.32% | −5.89% | 0% | −4.65% |
| Stop counting runs early | Stripes, runs and patterns | −1.30% | −2.36% | 0% | −1.47% |
| Write predictable LZW codes | Held frames and small changes | −5.13% | −16.31% | −0.63% | −12.58% |
| Write predictable LZW codes | Stripes, runs and patterns | −6.29% | −8.85% | −0.14% | −17.42% |
| Find changes and clears together | Transparent motion, fastest | −6.70% | −4.77% | 0% | −4.97% |
| Select Wasm loops and table layout | Stripes, runs and patterns | −6.21% | −17.80% | 0% | −25.96% |

The tests with one change kept the startup code from 3.5.0. With that
code, the first call can include compilation. For example, the first
encode-only call took 8.20% longer with direct LZW codes. The complete
encoder prepares the compression code during initialization.

In the default encode-only test, removing any change increased the
measured time for both the first call and later calls. The largest
effect on repeat time was 5.75% for the Wasm loops and table layout.

In the full library, three changes increased repeat time on the ten
standard inputs compared with builds that omitted them. The differences
were 0.21% for reuse, 0.63% for the early stop and 3.78% for the combined
scan. The control difference was 0.49%. We kept all three changes for
their effect on specific inputs and on the encode-only build. For example,
image reuse alone cut repeat time by 31.10% with local palettes on the
repeated motion test. The complete release reduced the mean time for
first and repeat calls in all eight standard comparisons with 3.5.0.
The detailed results include intervals for each comparison.

### How the encoder saves work

1. The encoder checks all input bytes before it copies a compressed image.
   It checks the previous canvas when that canvas affects the image.
   It keeps the delay of the current frame.
2. Each change of palette index needs another run code. The encoder stops
   counting when the shortest possible run stream cannot beat the dictionary.
   The length includes the clear codes, the end code and the GIF data blocks.
3. A solid prefix gives LZW phrases of length 1, 2, 3 and so on.
   The writer emits each complete phrase directly. It packs a single pixel
   in one operation. The highest index in a rectangle sets the minimum code
   width. A smaller width keeps the dictionary reset positions.
4. Unchanged margins cannot become transparent. In each changed row the
   encoder checks groups of 16 pixels for clears when SIMD is available.
   When the last image starts on a blank canvas, it includes every opaque
   pixel. In that case, the loop test stops at the first necessary clear.
   The indexed JavaScript writer also compares unaligned groups of bytes.
5. The build tests compared dictionary layouts, histogram scans and compiler
   options. A separate loop handles up to 16 indices. For other images a small
   sample selects the dictionary layout. Every lookup verifies the index.
   The layout changes the lookup time and keeps the same codes.

The selected histogram loop reads eight pixels at a time. It calculates
the two indices of each pair and adds the count and RGB values together
when both pixels select the same cell. This removes a second read and
write. A 16-pixel loop gave similar times but increased the size of the
encode-only Wasm module by 5,319 bytes.

For a run of one color, the encoder now checks four RGBA pixels at a time.
It writes a single index directly when the run contains one pixel. If a
frame has one color, the encoder continues to scan runs in the next frame.
When it finds multiple runs in a frame, it compares blocks of pixels in
later frames with the previous frame.

## Other inputs

The first three rows use eleven additional GIFs in the repository. The
test decodes each file and encodes the resulting RGBA frames. The tests first
used these files after the five experiments. A slower result on one
128×128 file led to a shorter scan for runs of one RGBA value. Another
test on a 32×32 file led to an earlier stop in the loop check.
The test then repeated all measurements on the final build.

| Inputs | Count | First encode | Repeat encode | GIF size | Smaller GIFs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Other GIFs, default | 11 | −8.49% | −7.98% | 0% | 0 |
| Other GIFs, fastest | 11 | −10.07% | −6.04% | 0% | 0 |
| Other GIFs, full library | 11 | −12.76% | −6.63% | 0% | 0 |
| Three million pixels | 1 | −11.31% | −12.07% | 0% | 0 |
| Transparent motion, fastest | 6 | −13.65% | −5.09% | 0% | 0 |
| Repeated motion, local palettes | 12 | −66.97% | −71.26% | 0% | 0 |
| Repeated and independent frames | 11 | −46.36% | −56.14% | −0.81% | 4 |
| Temporary overlays and repeats | 11 | −16.03% | −21.39% | −0.51% | 4 |
| Stripes, runs and patterns | 12 | −25.93% | −35.25% | −0.14% | 4 |
| Held frames and small changes | 9 | −17.91% | −24.69% | −0.63% | 4 |
| Held frames, fastest | 9 | −7.81% | −12.52% | −0.45% | 5 |
| Five smooth gradients | 5 | −11.39% | −10.72% | 0% | 0 |

### Indexed images and playback edits

The indexed writer accepts palette indices. The RGBA tests above also
include the time to find colors and assign indices. For the indexed input
tests, the writer receives ten animations and ten variations with a
moving marker. The timer includes the calls to `addFrameDelta` and the
copy of the completed file. The test checks all displayed frames.

| Operation | Inputs | Repeat time | 95% interval | GIF size |
| --- | ---: | ---: | ---: | ---: |
| Odd widths and offsets | 14 | −57.08% | −57.18% to −56.87% | −63.18% |
| Small indexed updates | 13 | −57.99% | −58.05% to −57.93% | −63.45% |
| Moving objects | 10 | −73.85% | −73.90% to −73.78% | −86.56% |
| Indexed input, Wasm ready | 20 | −75.64% | −75.71% to −75.40% | −8.09% |
| Indexed input, JavaScript | 20 | −53.03% | −53.05% to −53.00% | −5.59% |
| Loop and delay edits | 15 | −55.43% | −55.59% to −55.05% | 0% |

The next table isolates two changes to the indexed writer. These tests
call the writer with the same frame sequence and buffer size on both versions.

| Single change on 3.5.0 | Input | Time | GIF size |
| --- | --- | ---: | ---: |
| Compare offsets and edges | Odd widths and offsets | −43.25% | 0% |
| Pack one pixel directly | Small indexed updates | −6.03% | −1.94% |

### Other Node.js versions

| Node.js | Mode | First encode | Repeat encode | 95% interval for repeats | GIF size |
| --- | --- | ---: | ---: | ---: | ---: |
| v20.16.0 | Encode-only, default | −14.78% | −12.95% | −13.67% to −12.51% | 0% |
| v20.16.0 | Encode-only, fastest | −6.85% | −5.03% | −5.68% to −4.24% | 0% |
| v24.24.0 | Encode-only, default | −12.18% | −12.76% | −13.42% to −12.04% | 0% |
| v24.24.0 | Encode-only, fastest | −6.68% | −5.52% | −6.57% to −5.17% | 0% |

### Browser tests

Each test uses the default encode-only mode. The browser checks that the files match byte for byte.

| Browser | Version | Repeat time | 95% interval | GIF size |
| --- | --- | ---: | ---: | ---: |
| Chromium | 151.0.7922.34 | −13.29% | −14.62% to −12.09% | 0% |
| Firefox | 153.0 | −6.92% | −7.27% to −6.55% | 0% |
| WebKit | 26.5 | −8.91% | −11.93% to −8.45% | 0% |

### Additional measurements

We increased the sample count for the photograph, the MakeEmoji input
and four other animations. The control compares two copies of 3.5.0. The intervals use the same
method as the main measurements.

| Mode and inputs | Processes per build and input | First | 95% interval | Repeat | 95% interval | Control first | Control repeat |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Default (dance-128, clap-32) | 61 | −11.04% | −12.82% to −9.83% | −4.10% | −5.66% to −2.93% | +0.30% | +0.39% |
| Fastest (dance-128, clap-32) | 61 | −17.46% | −19.54% to −14.59% | −0.59% | −2.52% to +1.63% | −3.88% | −1.01% |
| Fastest (photographic) | 161 | +0.98% | +0.18% to +1.59% | −0.75% | −1.02% to −0.49% | +0.36% | +0.18% |
| Default (makeemoji-real) | 101 | −1.40% | −1.93% to −0.89% | −2.93% | −3.71% to −1.30% | −0.02% | −1.32% |
| Fastest (makeemoji-real) | 101 | −1.54% | −1.95% to −0.82% | −1.63% | −2.34% to −0.50% | +0.07% | −0.81% |
| Local (makeemoji-real) | 101 | −4.71% | −5.87% to −2.93% | −13.16% | −14.30% to −12.21% | −0.26% | +0.58% |
| Nearest (makeemoji-real) | 101 | −22.54% | −22.92% to −22.30% | −0.68% | −1.24% to −0.08% | +0.03% | +0.27% |
| Default (cat-96, hedge-267) | 51 | +0.08% | −0.41% to +0.77% | −0.02% | −0.20% to +0.32% | −0.08% | −0.02% |
| Fastest (cat-96, hedge-267) | 51 | −1.22% | −2.07% to −0.79% | +0.30% | +0.14% to +0.46% | +0.09% | 0% |

The averages do not describe every call. In the 161-process test of
the photograph in fastest mode, the median first call increased from
321.5 to 324.7 µs. The 95% interval for the change was +0.18% to +1.59%.
The repeat time fell from 228.5 to 226.8 µs. A separate test of a
repeating 19-pixel pattern gave a 2.41% increase for the first call.

On the 128×128 animation, repeat time fell by 2.08% in default mode
and 3.57% in fastest mode in the 61-process test. On the 32×32
animation, it fell by 6.07% in default mode. The fastest mode gave
8.416 µs and 8.625 µs, respectively, for 3.5.0 and 3.5.1. The interval
for this change was −1.46% to +7.03%. The long test below also gave an
interval that included zero for fastest mode.

The 51-process tests confirmed two small increases in repeat time.
For `hedge-267`, the default mode went from 12.961 to 13.027 ms
(+0.51%, interval +0.30% to +0.99%). For `cat-96`, the fastest mode
went from 6.528 to 6.579 ms (+0.79%, interval +0.65% to +1.09%).
Each file took less repeat time in the other mode. Both files matched
the 3.5.0 output in each mode.

### Long runs on the 32×32 animation

The short test times one encode at a time. To measure sustained use, a
separate test runs 2,048 warmup calls. Each process then times 17 batches
of 512 calls. The table gives microseconds per call. Each result uses the
median batch time in each of 25 processes per build. The first and last
output of each process matched 3.5.0 byte for byte.

| Mode | 3.5.0, µs | 3.5.1, µs | Change | 95% interval | 3.5.0 control |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 6.727 | 6.102 | −9.30% | −9.87% to −8.95% | +0.03% |
| Fastest | 5.220 | 5.207 | −0.25% | −1.46% to +1.26% | +0.08% |

## Memory and program size

The startup test uses generated frames. It prepares code for repeating
overlays, changes on a transparent background and both dictionary layouts.
Startup includes the module import. Each memory value is the size of Wasm
linear memory, in MiB. The test encodes the images in the order shown.

| After | 3.5.0 | Before these five changes | 3.5.1 |
| --- | ---: | ---: | ---: |
| Startup | 7.812 | 10.000 | 8.375 |
| MakeEmoji | 7.812 | 10.000 | 8.375 |
| One million pixels | 11.938 | 11.938 | 8.375 |
| Three million pixels | 28.375 | 28.375 | 23.875 |

A single frame can use more memory. In a fresh process a 1,024×800
frame used 10.000 MiB in 3.5.0 and 10.688 MiB in 3.5.1.
These figures cover only Wasm memory. They exclude the caller's
frames and JavaScript buffers.

| Node file | 3.5.0 bytes | 3.5.1 bytes | Change | 3.5.0 gzip | 3.5.1 gzip |
| --- | ---: | ---: | ---: | ---: | ---: |
| Encode-only JavaScript | 12,123 | 12,139 | +0.13% | 4,045 | 4,060 |
| Full JavaScript | 67,257 | 72,092 | +7.19% | 21,285 | 23,354 |
| Encode-only Wasm SIMD | 186,804 | 181,059 | −3.08% | 62,727 | 65,141 |
| Full Wasm SIMD | 359,508 | 344,243 | −4.25% | 117,504 | 119,933 |

The npm archive changed from 1,050,635 to 1,090,662 bytes (+3.81%). The gzip columns use level 9.

## Output checks

- For 60,000 generated animations with a limited palette, the tests
  compared 60,840 files per build. The new encoder made
  14,803 files smaller and 0 larger. It changed
  4,886 files without changing their length. All displayed pixels,
  delays and loop counts matched the input. The test decoded two loops.
  It also checked 444 outputs with Sharp.
- The type and export checks compared 7 package paths,
  6 JavaScript modules and 8 Wasm binaries.
  The Wasm tests compared 1,040 calls across the Node and web builds,
  with and without SIMD.
- The tests checked all 256 alpha thresholds in 7,168 encodes.
  They checked 55,000 pairs of indexed images against a pixel scan.
  The dictionary tests covered 108,728 inputs and
  778,914,298 pixels.
- In a 4,096×4,111 image, rounding overflow in 3.5.0 changed
  16,838,144 white pixels. The new encoder kept them white.
- The indexed writer tests compared 74,000 sequences with a writer that draws
  each complete update. The 3.5.0 output differed from the expected canvas
  in 36,162 cases. These tests concentrate on partial frames and disposal.
  They do not estimate the frequency of this error in other GIFs.
  Both local versions matched the expected canvas in all cases.
  Of the 37,838 correct 3.5.0 cases, 28,552 became smaller and
  1,970 became larger. A clear can cover a larger area to erase pixels
  left by previous frames. Compared with the version before these five
  changes, 5,396 indexed files became smaller and 0 became larger.

The release checks passed on Node.js 22.23.4. All 384 JavaScript tests
also passed on Node.js 20.16.0. Rust passed 109 tests in the full build
and 32 in the encoder build. The 109 tests passed again with AddressSanitizer.
Three one-minute fuzz tests completed 256,299 runs without a failure.

The independent tests used omggif and Sharp with 12 inputs, three settings,
two compression modes and both scalar and SIMD builds. Chromium, Firefox
and WebKit passed 36 browser tests. The tests checked each displayed frame
in Chromium and Firefox. Both entry points passed the Vite development
and production tests in Chromium.

All 1,728 combinations of histogram input and build in the selection tests
matched 3.5.0. The final test repeated 288 inputs against 3.5.0 and the
previous local build. Both sets of 288 matched byte for byte. A separate
calculation checked the expected color of 2,088,960 pixels.

## One call in a new process

The test uses the eight MakeEmoji frames and fastest mode. Each output
has 74,328 bytes. The first timer includes reading the fixture, loading
the module, preparing Wasm and encoding the GIF. The second timer starts
after preparation, with no previous call on these frames. Both timers
exclude the time to start Node.js. Each cell uses the median of 41 fresh
processes. The test alternates the order of the two versions.

| Entry point | Timer | 3.5.0, ms | 3.5.1, ms | Change |
| --- | --- | ---: | ---: | ---: |
| Encode-only | From file read | 21.527 | 28.922 | +34.35% |
| Encode-only | After preparation | 0.528 | 0.510 | −3.28% |
| Full library | From file read | 21.007 | 29.392 | +39.91% |
| Full library | After preparation | 0.543 | 0.505 | −6.96% |

In a separate MakeEmoji comparison, the median of 51 calls after ten
warmup calls was 0.325 ms for wtfgif in fastest mode. The median was
147.513 ms for image-q with omggif. These encoders produced 74,328 and
38,339 bytes, respectively. The RGB PSNR values were 34.12 and 31.47 dB.
The file sizes and image quality differ.

For a new process, the median time from file read was 28.831 ms for
wtfgif and 184.625 ms for image-q with omggif. Including process startup
and shutdown, the medians were 55.604 ms and 214.066 ms. A separate
test started the wtfgif timer after initialization and measured 0.510 ms
for its first encode.

Use `npm run bench:rgba` for an initialized encoder. Use
`BENCH_PHASES=1 BENCH_ITERATIONS=41 npm run bench:rgba:cold:encode`
for a new process. Set `BENCH_INITIALIZED_FIRST=1` to start the timer
after initialization.

## Measurement method

The main Node.js tests used an Apple M3 Pro and Node.js v22.23.4. The default comparison
used 35 fresh processes per build and input, and 59 for MakeEmoji.
Each process loaded one build and one input. The test rotated the build
order and reversed it on alternate rounds. After initialization it wrote
to a 64 MiB array and yielded to the event loop. It timed the first encode,
ran three more calls and timed seven repeat calls.

For each process the repeat time is the median of seven measurements.
For each input the time is the median across processes. The summary uses
the geometric mean of the ratios of 3.5.1 to 3.5.0. Each input has equal weight.
The intervals use 4,000 bootstrap samples of paired rounds.
These intervals describe this machine and these inputs. Many comparisons
can make small differences look significant by chance.

The checker compared the displayed pixels, alpha values, loop count,
dimensions and frame delays. It checked PSNR and SSIM against the input.
For small images it reduced the SSIM window to fit the image. It read
the delay from the current graphic control block. A frame without that block
has zero delay. The checker never reused a delay from the preceding frame.

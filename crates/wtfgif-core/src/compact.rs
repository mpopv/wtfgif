//! Compact GIF assembly for the public quality encoder.
//!
//! All techniques here are lossless: every decoded, composited frame is the
//! same as a literal full-frame encoding of the same palette indices.
//!
//! * Run-aware LZW codes. The stream keeps the literal writer's single code
//!   width and clear interval, but a repeated palette index is emitted through
//!   codes the decoder has already built for longer runs of that index. Each
//!   new run length is created through LZW's "code equals the next entry"
//!   rule, so a fresh run of `k * (k + 1) / 2` pixels needs only `k` codes.
//!   Every code still covers at least one pixel and the width never grows, so
//!   the stream is never longer than the literal stream. Flat images with few
//!   colors may use a wider code than their palette needs, which leaves room
//!   for more run codes per clear; a frame falls back to the palette's own
//!   width if the wider stream would be longer than a literal one.
//! * Frame differencing. A later frame is cropped to the rectangle that changed
//!   since the previous frame, and unchanged pixels inside that rectangle use
//!   the transparent index, which turns static areas into long runs. Frames
//!   that turn an opaque pixel transparent cannot be expressed this way, so
//!   the previous frame clears those pixels before the next draw. Both modes
//!   can omit transparent margins. For an A/B/A sequence, B can
//!   restore the previous canvas so the return to A needs only one pixel.
//! * Full-dictionary LZW (smallest mode only). Each image is also coded with
//!   greedy LZW, and the shorter of the two streams is kept, so the smallest
//!   mode is never larger than the fastest one.

use super::*;

// Each code can extend a run by one pixel. At most 254 data codes fit
// between two clear codes at the largest minimum code size.
const RUN_LENGTH_LIMIT: usize = (1 << 8) - 2;
const RUN_CODE_STRIDE: usize = 256;
const RUN_CODE_TABLE_LEN: usize = (RUN_LENGTH_LIMIT + 1) * RUN_CODE_STRIDE;
const BYTE_LANES: u64 = 0x0101_0101_0101_0101;
// The grouped run detector in `run_lzw_codes` tests three equal pairs.
const _: () = assert!(MIN_CODED_RUN == 4);

pub(crate) struct CompactScratch {
    /// Store codes for each length together. Short runs of different
    /// colors then use adjacent rows near the start of the table.
    run_codes: Vec<u16>,
    /// Pixels of the current differenced rectangle.
    pixels: Vec<u8>,
    /// The same rectangle with unchanged pixels marked by the fill index.
    filled: Vec<u8>,
    plans: Vec<FramePlan>,
    /// String table for the smallest mode's full-dictionary LZW.
    dictionary: Vec<u32>,
}

reusable_cells! {
    static REUSABLE_COMPACT_SCRATCH: CompactScratch = CompactScratch {
            run_codes: Vec::new(),
            pixels: Vec::new(),
            filled: Vec::new(),
            plans: Vec::new(),
            dictionary: Vec::new(),
        };
}

/// Local palettes use a full image for each frame. The literal size depends
/// only on the palette size and pixel count, so write only the winning stream
/// when dictionary coding saves space.
pub(crate) fn write_local_palette_image(
    output: &mut Vec<u8>,
    pixels: &[u8],
    minimum_code_size: u8,
    color_count: usize,
    smallest: bool,
) -> Result<(), String> {
    if smallest {
        let literal_length = literal_lzw_block_size(pixels.len(), minimum_code_size)?;
        let start = output.len();
        let completed = REUSABLE_COMPACT_SCRATCH.with(|scratch| {
            let mut scratch = scratch.borrow_mut();
            let dictionary = &mut scratch.dictionary;
            if dictionary.len() < DICTIONARY_SLOTS {
                dictionary.resize(DICTIONARY_SLOTS, 0);
            }
            write_dictionary_lzw_image(output, pixels, minimum_code_size, dictionary, true)
        });
        if completed && output.len() - start <= literal_length {
            return Ok(());
        }
        output.truncate(start);
    }
    // The local quantizer has already mapped each pixel to this palette.
    encode_indexed_literal_lzw_direct_to_unchecked(output, pixels, minimum_code_size, color_count)
}

/// How the compact writer lays out and codes frames. Every combination
/// decodes to the same composited frames.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct CompactOptions {
    /// Write every frame as a full-canvas image, the historical layout.
    pub(crate) independent_frames: bool,
    /// Also code each image with full-dictionary LZW and keep the shorter
    /// stream: the smallest mode. Otherwise only the run-aware stream is
    /// written: the fastest mode.
    pub(crate) smallest: bool,
    /// Use exact nearest-color assignment after a quality palette is selected.
    pub(crate) nearest: bool,
}

/// An inclusive pixel rectangle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Rect {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

impl Rect {
    const PIXEL: Self = Self {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };

    fn union(self, other: Rect) -> Rect {
        Rect {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }

    fn width(&self) -> usize {
        self.right - self.left + 1
    }

    fn height(&self) -> usize {
        self.bottom - self.top + 1
    }
}

/// Grow an optional bounding box to include columns `first..=last` of `row`.
fn include(bounds: &mut Option<Rect>, row: usize, first: usize, last: usize) {
    let span = Rect {
        left: first,
        top: row,
        right: last,
        bottom: row,
    };
    *bounds = Some(bounds.map_or(span, |bounds| bounds.union(span)));
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FramePlan {
    rect: Rect,
    /// True if this image can use pixels left on the canvas.
    delta: bool,
    disposal: u8,
    /// A transparent margin was trimmed from a full-canvas plan.
    cropped_full: bool,
    /// Part of the canvas cleared before a delta frame is drawn.
    cleared: Option<Rect>,
}

impl FramePlan {
    fn full(width: usize, height: usize) -> Self {
        Self {
            rect: Rect {
                left: 0,
                top: 0,
                right: width - 1,
                bottom: height - 1,
            },
            delta: false,
            disposal: 0,
            cropped_full: false,
            cleared: None,
        }
    }

    fn covers(&self, width: usize, height: usize) -> bool {
        self.rect.left == 0
            && self.rect.top == 0
            && self.rect.width() == width
            && self.rect.height() == height
    }

    fn write_header(&self, output: &mut Vec<u8>, delay: u16, transparent: Option<u8>) {
        write_indexed_gif_frame_header(
            output,
            self.rect.left as u16,
            self.rect.top as u16,
            self.rect.width() as u16,
            self.rect.height() as u16,
            delay,
            transparent,
            self.disposal,
        );
    }
}

/// Encode already-indexed frames as one global-palette GIF.
///
/// `options.independent_frames` keeps the historical layout, in which every
/// frame is a full-canvas image that can be decoded or reordered without its
/// neighbors.
#[allow(clippy::too_many_arguments)]
pub(crate) fn encode_indexed_gif_compact(
    mut output: Vec<u8>,
    index_stream: &[u8],
    width: u16,
    height: u16,
    frame_count: usize,
    palette_rgb: &[u32],
    delays: DelaySource<'_>,
    loop_count: i32,
    transparent_index: Option<u8>,
    options: CompactOptions,
) -> Result<Vec<u8>, String> {
    // Explicit Wasm initialization compiles this path with an empty sentinel.
    if frame_count == 0 && index_stream.is_empty() && palette_rgb.is_empty() {
        output.clear();
        return Ok(output);
    }
    if width == 0 || height == 0 {
        return Err("Width/Height invalid".to_string());
    }
    if frame_count == 0 {
        return Err("Frame count must be greater than zero".to_string());
    }
    if loop_count < -1 || loop_count > i32::from(u16::MAX) {
        return Err("Loop count invalid".to_string());
    }
    delays.validate(frame_count)?;
    let color_count = checked_palette_color_count(palette_rgb.len())?;
    let frame_len = usize::from(width) * usize::from(height);
    let expected_len = frame_len
        .checked_mul(frame_count)
        .ok_or_else(|| "Frame stream overflow".to_string())?;
    if index_stream.len() != expected_len {
        return Err("Indexed frame stream length does not match dimensions".to_string());
    }
    if transparent_index.is_some_and(|index| usize::from(index) >= color_count) {
        return Err("Transparent index is outside the palette".to_string());
    }
    let minimum_code_size = (log2_pow2(color_count) as u8).max(2);

    // Reserve the literal-stream bound at the widest code size once, so frame
    // writers never reallocate and copy the GIF assembled so far.
    let image_bound = literal_lzw_block_size(frame_len, 8)? + 8;
    let capacity = (8 + 10 + image_bound)
        .checked_mul(frame_count)
        .and_then(|frames| frames.checked_add(13 + color_count * 3 + 19 + 1 + 8))
        .ok_or_else(|| "Encoded GIF size overflow".to_string())?;
    output.clear();
    output.reserve(capacity);
    write_indexed_gif_header(&mut output, width, height, palette_rgb, color_count);
    write_loop_extension(&mut output, loop_count);

    REUSABLE_COMPACT_SCRATCH.with(|scratch| {
        let mut scratch = scratch.borrow_mut();
        let CompactScratch {
            run_codes,
            pixels,
            filled,
            plans,
            dictionary,
        } = &mut *scratch;
        if run_codes.len() < RUN_CODE_TABLE_LEN {
            run_codes.resize(RUN_CODE_TABLE_LEN, 0);
        }
        if options.smallest && dictionary.len() < DICTIONARY_SLOTS {
            dictionary.resize(DICTIONARY_SLOTS, 0);
        }
        plan_frames(
            plans,
            index_stream,
            width,
            height,
            frame_count,
            transparent_index,
            options.independent_frames,
        );
        if !options.independent_frames {
            optimize_layout(
                plans,
                index_stream,
                usize::from(width),
                usize::from(height),
                transparent_index,
            );
        }
        // A palette with an unused slot can mark unchanged pixels without a
        // larger color table, even when no source pixel is transparent.
        let fill_index = transparent_index
            .or_else(|| (palette_rgb.len() < color_count).then_some(palette_rgb.len() as u8));
        let mut previous: &[u8] = &[];
        // Keep the image offsets for the two previous frames and the
        // start of the last frame header. The delay is in that header.
        let mut recent = [0; 3];
        for (frame_index, plan) in plans.iter().enumerate() {
            let frame = &index_stream[frame_index * frame_len..(frame_index + 1) * frame_len];
            let frame_transparent = if plan.delta {
                fill_index
            } else {
                transparent_index
            };
            let frame_start = output.len();
            plan.write_header(&mut output, delays.get(frame_index), frame_transparent);
            // A one-pixel image must also advance the offsets.
            let [older, last, last_frame] = recent;
            let image_start = output.len();
            recent = [last, image_start, frame_start];
            if plan.rect.left == plan.rect.right && plan.rect.top == plan.rect.bottom {
                let index = frame[plan.rect.top * usize::from(width) + plan.rect.left];
                write_pixel(&mut output, index);
                previous = frame;
                continue;
            }
            // Marking unchanged pixels with the fill index gives the run-aware
            // stream long runs, but only pays when the rectangle leaves a large
            // static area; otherwise the frame's own pixels are written.
            let fills = plan.delta
                && fill_index.is_some()
                && plan.rect.width() * plan.rect.height() * 4 <= frame_len * 3;
            // Only reuse independent images and restored overlays. The
            // rectangle, disposal and source pixels must all match. A
            // cropped image can change back to full size during encoding.
            if (options.independent_frames || plan.disposal == 3) && !plan.cropped_full {
                // A restored overlay leaves the same canvas before the
                // next overlay. The layout check already compared the
                // background pixels inside this rectangle.
                let end = (frame_index + 1) * frame_len;
                let append = if options.independent_frames
                    && frame_index > 0
                    && same_image(index_stream, end, frame_len, frame_len)
                {
                    Some(last..frame_start)
                } else if frame_index >= 2
                    && plans[frame_index - 2] == *plan
                    && same_image(index_stream, end, 2 * frame_len, frame_len)
                {
                    Some(older..last_frame)
                } else {
                    None
                };
                if let Some(bytes) = append {
                    output.extend_from_within(bytes);
                    previous = frame;
                    continue;
                }
            }
            if options.smallest {
                // LZW codes a frame's own pixels as well as or better than
                // marked ones on the corpus, so it only crops.
                let own = cropped_pixels(
                    previous,
                    frame,
                    width,
                    height,
                    plan,
                    transparent_index,
                    pixels,
                );
                let mut best_length = if write_dictionary_lzw_image(
                    &mut output,
                    own,
                    minimum_code_size,
                    dictionary,
                    true,
                ) {
                    output.len() - image_start
                } else if fills || plan.cropped_full {
                    // Compare the remaining run streams, including the uncropped frame.
                    usize::MAX
                } else {
                    // Only one candidate remains. No counting pass is needed.
                    write_run_lzw_image_best(&mut output, own, minimum_code_size, run_codes);
                    previous = frame;
                    continue;
                };
                let mut run_image = None;
                // Images LZW cannot shrink, such as noise, are shorter as the
                // run-aware stream, which never exceeds a literal one. That
                // stream spends at least one code per run of equal pixels, so
                // it is only counted exactly when LZW is longer than that.
                let run_floor = run_block_floor(own, minimum_code_size, best_length);
                if best_length > run_floor {
                    if let Some((size, length)) =
                        shorter_run_image(own, minimum_code_size, run_codes, best_length)
                    {
                        best_length = length;
                        run_image = Some((own, size));
                    }
                }
                // The fastest mode's stream for this frame is also a candidate,
                // so the smallest mode is never larger.
                if fills {
                    fill_delta_pixels(
                        previous,
                        frame,
                        usize::from(width),
                        plan,
                        fill_index,
                        transparent_index,
                        filled,
                    );
                    if let Some((size, length)) =
                        shorter_run_image(filled, minimum_code_size, run_codes, best_length)
                    {
                        best_length = length;
                        run_image = Some((filled.as_slice(), size));
                    }
                }
                // Keep the full frame if it costs less. Cropping
                // preserves pixel order, so the full frame has at least as many
                // runs as the crop and the same lower bound applies.
                if plan.cropped_full && best_length > run_floor {
                    if let Some((size, _)) =
                        shorter_run_image(frame, minimum_code_size, run_codes, best_length)
                    {
                        output.truncate(frame_start);
                        write_indexed_gif_frame_header(
                            &mut output,
                            0,
                            0,
                            width,
                            height,
                            delays.get(frame_index),
                            frame_transparent,
                            plan.disposal,
                        );
                        run_image = Some((frame, size));
                    }
                }
                if let Some((image, size)) = run_image {
                    output.truncate(image_start);
                    write_run_lzw_image(&mut output, image, size, run_codes);
                }
            } else {
                let image: &[u8] = if fills {
                    fill_delta_pixels(
                        previous,
                        frame,
                        usize::from(width),
                        plan,
                        fill_index,
                        transparent_index,
                        filled,
                    );
                    filled.as_slice()
                } else {
                    cropped_pixels(
                        previous,
                        frame,
                        width,
                        height,
                        plan,
                        transparent_index,
                        pixels,
                    )
                };
                write_run_lzw_image_best(&mut output, image, minimum_code_size, run_codes);
            }
            previous = frame;
        }
    });
    output.push(0x3b);
    Ok(output)
}

/// Compare the complete index range, including the final partial word.
#[inline(never)]
fn same_image(stream: &[u8], end: usize, back: usize, len: usize) -> bool {
    let a = &stream[end - len..end];
    let b = &stream[end - back - len..end - back];
    a[0] == b[0]
        && a[len - 1] == b[len - 1]
        && a[len / 2] == b[len / 2]
        && rgba_ranges_equal(a.as_ptr(), b.as_ptr(), len / 4)
        && a[len / 4 * 4..] == b[len / 4 * 4..]
}

/// One pixel needs only a clear, the index and an end code. A dictionary
/// cannot shorten this sequence. Pack all three codes in the same word.
#[inline(always)]
fn write_pixel(output: &mut Vec<u8>, index: u8) {
    let bits = (8 - index.leading_zeros() as u8).max(2);
    let clear = 1u32 << bits;
    let width = bits + 1;
    let codes = clear | (u32::from(index) << width) | ((clear + 1) << (2 * width));
    let length = (width * 3).div_ceil(8);
    output.extend_from_slice(&[bits, length]);
    output.extend_from_slice(&codes.to_le_bytes()[..usize::from(length)]);
    output.push(0);
}

/// For A/B/A, restoring the canvas after B makes the return to A free
/// except for a single pixel to hold its delay. Both copies of A must
/// leave the canvas intact so the neighboring plans remain valid.
#[inline(never)]
fn optimize_layout(
    plans: &mut [FramePlan],
    stream: &[u8],
    width: usize,
    height: usize,
    transparent: Option<u8>,
) {
    let frame_len = width * height;
    for index in 2..plans.len() {
        if plans[index - 2].disposal != 1
            || plans[index].disposal != 1
            || plans[index].rect == Rect::PIXEL
        {
            continue;
        }
        // Both changes need exactly the same bounds if B leaves the canvas
        // intact. If B clears, the returning image can redraw a subset.
        let b = plans[index - 1].rect;
        let returning = plans[index].rect;
        if b != returning && (plans[index - 1].disposal == 1 || b.union(returning) != b) {
            continue;
        }
        // Neither transition touches pixels outside B's rectangle. Compare
        // the span of affected rows in a single contiguous SIMD pass.
        let start = index * frame_len + b.top * width + b.left;
        let end = index * frame_len + b.bottom * width + b.right + 1;
        let left = &stream[start - 2 * frame_len..end - 2 * frame_len];
        let right = &stream[start..end];
        let words = left.len() / 4;
        if rgba_ranges_equal(left.as_ptr(), right.as_ptr(), words)
            && left[words * 4..] == right[words * 4..]
        {
            plans[index - 1].disposal = 3;
            plans[index].cleared = None;
            plans[index].rect = Rect::PIXEL;
        }
    }
    let Some(transparent) = transparent else {
        return;
    };
    for (index, plan) in plans.iter_mut().enumerate() {
        if (index == 0 || plan.disposal == 2) && plan.covers(width, height) {
            // Transparent margins are already clear before this image and
            // stay clear afterwards, even when the previous canvas is kept.
            let frame = &stream[index * frame_len..(index + 1) * frame_len];
            plan.rect = opaque_bounds(frame, width, transparent);
            plan.cropped_full = !plan.covers(width, height);
        }
    }
}

/// Stop as soon as the crop spans all columns. Empty rows need only
/// be scanned once, including those above and below the image.
fn opaque_bounds(frame: &[u8], width: usize, transparent: u8) -> Rect {
    let mut rows = frame.chunks_exact(width).enumerate();
    let mut visible = |(row, pixels): (usize, &[u8])| {
        opaque_span(pixels, transparent).map(|(first, last)| Rect {
            left: first,
            right: last,
            top: row,
            bottom: row,
        })
    };
    let Some(mut bounds) = rows.find_map(&mut visible) else {
        return Rect::PIXEL;
    };
    if let Some(bottom) = rows.by_ref().rev().find_map(&mut visible) {
        bounds = bounds.union(bottom);
    }
    for span in rows.filter_map(visible) {
        if bounds.width() == width {
            break;
        }
        bounds = bounds.union(span);
    }
    bounds
}

fn plan_frames(
    plans: &mut Vec<FramePlan>,
    index_stream: &[u8],
    width: u16,
    height: u16,
    frame_count: usize,
    transparent_index: Option<u8>,
    independent_frames: bool,
) {
    let (width, height) = (usize::from(width), usize::from(height));
    let frame_len = width * height;
    let frame = |index: usize| &index_stream[index * frame_len..(index + 1) * frame_len];
    plans.clear();
    if frame_count == 0 {
        return;
    }
    if independent_frames || frame_count == 1 {
        let disposal = if transparent_index.is_some() { 2 } else { 0 };
        plans.extend((0..frame_count).map(|_| FramePlan {
            disposal,
            ..FramePlan::full(width, height)
        }));
        return;
    }

    plans.push(FramePlan::full(width, height));
    for frame_index in 1..frame_count {
        let (before, after) = (frame(frame_index - 1), frame(frame_index));
        let previous = &mut plans[frame_index - 1];
        let previous_rect = previous.rect;
        let (changes, clears) = if let Some(index) = transparent_index {
            // A single clear suffices for a full canvas or an image that
            // started on a blank canvas. Otherwise find the exact bounds.
            let erase = if previous_rect.width() * previous_rect.height() * 4 >= frame_len * 3 {
                Some(FramePlan::full(width, height).rect)
            } else if !previous.delta {
                Some(previous_rect)
            } else {
                None
            };
            changed_and_cleared(before, after, width, index, erase)
        } else if before[0] != after[0] && before[frame_len - 1] != after[frame_len - 1] {
            // Two changed corners prove that the bounds span the canvas.
            (Some(FramePlan::full(width, height).rect), None)
        } else {
            (changed_rect(before, after, width), None)
        };
        let (rect, cleared, delta) = match (clears, transparent_index) {
            (Some(clears), Some(index)) => {
                // Include all pixels that turn transparent in the previous
                // frame's restore-to-background rectangle.
                previous.disposal = 2;
                previous.rect = previous_rect.union(clears);
                if !previous.delta || previous.covers(width, height) {
                    // No pixels remain on the canvas. Draw only this image's
                    // opaque bounds. A transparent fill would change nothing.
                    (Some(opaque_bounds(after, width, index)), None, false)
                } else {
                    let cleared = previous.rect;
                    (
                        changed_rect_after_clear(before, after, width, index, cleared),
                        Some(cleared),
                        true,
                    )
                }
            }
            _ => {
                previous.disposal = 1;
                (changes, None, true)
            }
        };
        plans.push(FramePlan {
            // An unchanged frame still needs an image: one kept pixel.
            rect: rect.unwrap_or(Rect::PIXEL),
            delta,
            disposal: 1,
            cropped_full: false,
            cleared,
        });
    }

    // Decoders that keep the canvas when an animation repeats draw frame 0
    // over the last frame, so the last frame clears what frame 0 does not show.
    let last = frame_count - 1;
    if let Some(index) = transparent_index {
        let plan = &mut plans[last];
        // On a blank canvas, all opaque pixels lie inside the last
        // image. Stop at the first pixel that needs to be cleared.
        let fixed = (!plan.delta).then_some(plan.rect);
        let (_, clears) = changed_and_cleared(frame(last), frame(0), width, index, fixed);
        if let Some(clears) = clears {
            plan.disposal = 2;
            plan.rect = plan.rect.union(clears);
        }
    }
}

/// Bytes equal to zero become `0x80` in their lane; every other lane is zero.
#[inline(always)]
fn zero_byte_lanes(value: u64) -> u64 {
    const LOW: u64 = 0x7f7f_7f7f_7f7f_7f7f;
    !(((value & LOW).wrapping_add(LOW)) | value | LOW)
}

#[inline(always)]
unsafe fn load_u64(pointer: *const u8) -> u64 {
    u64::from_le(std::ptr::read_unaligned(pointer.cast::<u64>()))
}

/// Bounds of the pixels that change between two frames.
fn changed_rect(before: &[u8], after: &[u8], width: usize) -> Option<Rect> {
    let mut bounds = None;
    for (row, (before, after)) in before
        .chunks_exact(width)
        .zip(after.chunks_exact(width))
        .enumerate()
    {
        if let Some((first, last)) = changed_span(before, after) {
            include(&mut bounds, row, first, last);
        }
    }
    bounds
}

/// Bounds of the pixels a frame must draw after the previous frame's
/// `cleared` rectangle has been restored to transparent.
fn changed_rect_after_clear(
    before: &[u8],
    after: &[u8],
    width: usize,
    transparent: u8,
    cleared: Rect,
) -> Option<Rect> {
    let mut bounds = None;
    for (row, (before, after)) in before
        .chunks_exact(width)
        .zip(after.chunks_exact(width))
        .enumerate()
    {
        if row < cleared.top || row > cleared.bottom {
            if let Some((first, last)) = changed_span(before, after) {
                include(&mut bounds, row, first, last);
            }
            continue;
        }
        let (left, right) = (cleared.left, cleared.right + 1);
        let spans = [
            changed_span(&before[..left], &after[..left]),
            opaque_span(&after[left..right], transparent).map(|(a, b)| (a + left, b + left)),
            changed_span(&before[right..], &after[right..]).map(|(a, b)| (a + right, b + right)),
        ];
        for (first, last) in spans.into_iter().flatten() {
            include(&mut bounds, row, first, last);
        }
    }
    bounds
}

/// Locate changes in one pass over the rows. Only changed pixels can
/// become transparent. If a fixed rectangle can clear them, stop at the
/// first such pixel. A clear invalidates the ordinary change bounds.
fn changed_and_cleared(
    before: &[u8],
    after: &[u8],
    width: usize,
    transparent: u8,
    fixed_clear: Option<Rect>,
) -> (Option<Rect>, Option<Rect>) {
    let mut changes = None;
    let mut clears = None;
    let key = u64::from(transparent) * BYTE_LANES;
    for (y, (old_row, new_row)) in before
        .chunks_exact(width)
        .zip(after.chunks_exact(width))
        .enumerate()
    {
        // A short row fits in two masks. Test each pixel once.
        if width < 8 {
            let mut change = 0u32;
            let mut clear = 0u32;
            for x in 0..width {
                let different = u32::from(old_row[x] != new_row[x]) << x;
                change |= different;
                if new_row[x] == transparent {
                    clear |= different;
                }
            }
            if clear != 0 {
                if fixed_clear.is_some() {
                    return (None, fixed_clear);
                }
                include(
                    &mut clears,
                    y,
                    clear.trailing_zeros() as usize,
                    31 - clear.leading_zeros() as usize,
                );
            }
            if change != 0 {
                include(
                    &mut changes,
                    y,
                    change.trailing_zeros() as usize,
                    31 - change.leading_zeros() as usize,
                );
            }
            continue;
        }
        // Unchanged margins cannot turn transparent.
        let Some((first, last)) = changed_span(old_row, new_row) else {
            continue;
        };
        include(&mut changes, y, first, last);
        let mut x = first;
        let mut left = width;
        let mut right = 0;
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            use core::arch::wasm32::{
                i8x16_bitmask, i8x16_eq, u8x16_splat, v128_andnot, v128_any_true, v128_load,
            };
            let key = u8x16_splat(transparent);
            while x + 16 <= last + 1 {
                // SAFETY: Both rows contain the 16 pixels at x.
                let old = unsafe { v128_load(old_row.as_ptr().add(x).cast()) };
                let new = unsafe { v128_load(new_row.as_ptr().add(x).cast()) };
                let erased = v128_andnot(i8x16_eq(new, key), i8x16_eq(old, key));
                if v128_any_true(erased) {
                    if fixed_clear.is_some() {
                        return (None, fixed_clear);
                    }
                    let mask = i8x16_bitmask(erased);
                    left = left.min(x + mask.trailing_zeros() as usize);
                    right = x + 15 - mask.leading_zeros() as usize;
                }
                x += 16;
            }
        }
        while x + 8 <= last + 1 {
            // SAFETY: Both rows have eight pixels at this position.
            let old = unsafe { load_u64(old_row.as_ptr().add(x)) };
            let new = unsafe { load_u64(new_row.as_ptr().add(x)) };
            let erased = zero_byte_lanes(new ^ key) & !zero_byte_lanes(old ^ key);
            if erased != 0 {
                if fixed_clear.is_some() {
                    return (None, fixed_clear);
                }
                left = left.min(x + erased.trailing_zeros() as usize / 8);
                right = x + 7 - erased.leading_zeros() as usize / 8;
            }
            x += 8;
        }
        while x <= last {
            if new_row[x] == transparent && old_row[x] != transparent {
                if fixed_clear.is_some() {
                    return (None, fixed_clear);
                }
                left = left.min(x);
                right = x;
            }
            x += 1;
        }
        if left != width {
            include(&mut clears, y, left, right);
        }
    }
    (changes, clears)
}

/// First and last differing columns of a row.
fn changed_span(before: &[u8], after: &[u8]) -> Option<(usize, usize)> {
    let width = before.len();
    let mut first = 0usize;
    while first + 8 <= width {
        let difference =
            unsafe { load_u64(before.as_ptr().add(first)) ^ load_u64(after.as_ptr().add(first)) };
        if difference != 0 {
            first += difference.trailing_zeros() as usize / 8;
            break;
        }
        first += 8;
    }
    while first < width && before[first] == after[first] {
        first += 1;
    }
    if first == width {
        return None;
    }
    let mut last = width;
    while last >= first + 8 {
        let difference = unsafe {
            load_u64(before.as_ptr().add(last - 8)) ^ load_u64(after.as_ptr().add(last - 8))
        };
        if difference != 0 {
            return Some((first, last - 1 - difference.leading_zeros() as usize / 8));
        }
        last -= 8;
    }
    while before[last - 1] == after[last - 1] {
        last -= 1;
    }
    Some((first, last - 1))
}

/// First and last pixels of a row that are not `transparent`.
fn opaque_span(pixels: &[u8], transparent: u8) -> Option<(usize, usize)> {
    let lanes = u64::from(transparent) * BYTE_LANES;
    let width = pixels.len();
    let mut first = 0usize;
    while first + 8 <= width {
        let opaque = unsafe { load_u64(pixels.as_ptr().add(first)) } ^ lanes;
        if opaque != 0 {
            first += opaque.trailing_zeros() as usize / 8;
            break;
        }
        first += 8;
    }
    while first < width && pixels[first] == transparent {
        first += 1;
    }
    if first == width {
        return None;
    }
    let mut last = width;
    while last >= first + 8 {
        let opaque = unsafe { load_u64(pixels.as_ptr().add(last - 8)) } ^ lanes;
        if opaque != 0 {
            return Some((first, last - 1 - opaque.leading_zeros() as usize / 8));
        }
        last -= 8;
    }
    while pixels[last - 1] == transparent {
        last -= 1;
    }
    Some((first, last - 1))
}

/// The frame's own pixels inside the plan's rectangle: the frame itself when
/// the rectangle covers the canvas, otherwise a copy in `pixels`.
fn cropped_pixels<'a>(
    previous: &[u8],
    frame: &'a [u8],
    width: u16,
    height: u16,
    plan: &FramePlan,
    transparent_index: Option<u8>,
    pixels: &'a mut Vec<u8>,
) -> &'a [u8] {
    if plan.covers(usize::from(width), usize::from(height)) {
        return frame;
    }
    fill_delta_pixels(
        previous,
        frame,
        usize::from(width),
        plan,
        None,
        transparent_index,
        pixels,
    );
    pixels
}

/// Copy the plan's rectangle of `current` into `pixels`. With a fill index,
/// a pixel the canvas already shows becomes that index unless keeping its own
/// value continues the run that is already being emitted. The canvas shows
/// the previous frame, except inside a cleared rectangle, where it is
/// transparent.
fn fill_delta_pixels(
    previous: &[u8],
    current: &[u8],
    width: usize,
    plan: &FramePlan,
    fill_index: Option<u8>,
    transparent_index: Option<u8>,
    pixels: &mut Vec<u8>,
) {
    let rect = plan.rect;
    pixels.clear();
    pixels.reserve(rect.width() * rect.height());
    let Some(fill) = fill_index else {
        for row in rect.top..=rect.bottom {
            let start = row * width;
            pixels.extend_from_slice(&current[start + rect.left..=start + rect.right]);
        }
        return;
    };
    debug_assert_eq!(previous.len(), current.len());
    resize_output_uninitialized(pixels, rect.width() * rect.height());
    let mut writer = FillWriter {
        output: pixels.as_mut_ptr(),
        position: 0,
        last: fill,
        fill,
    };
    for row in rect.top..=rect.bottom {
        let start = row * width;
        let before = &previous[start..start + width];
        let after = &current[start..start + width];
        match (plan.cleared, transparent_index) {
            (Some(cleared), Some(transparent)) if (cleared.top..=cleared.bottom).contains(&row) => {
                // Clamp the cleared columns to this frame's rectangle.
                let inner_left = cleared.left.clamp(rect.left, rect.right + 1);
                let inner_right = (cleared.right + 1).clamp(rect.left, rect.right + 1);
                writer.segment(
                    Some(&before[rect.left..inner_left]),
                    &after[rect.left..inner_left],
                    transparent,
                );
                writer.segment(None, &after[inner_left..inner_right], transparent);
                writer.segment(
                    Some(&before[inner_right..=rect.right]),
                    &after[inner_right..=rect.right],
                    transparent,
                );
            }
            _ => writer.segment(
                Some(&before[rect.left..=rect.right]),
                &after[rect.left..=rect.right],
                0,
            ),
        }
    }
    debug_assert_eq!(writer.position, pixels.len());
}

struct FillWriter {
    output: *mut u8,
    position: usize,
    last: u8,
    fill: u8,
}

impl FillWriter {
    /// Append `after`, treating each pixel equal to the canvas as unchanged.
    /// The canvas is `before`, or all `transparent` when `before` is `None`.
    fn segment(&mut self, before: Option<&[u8]>, after: &[u8], transparent: u8) {
        if before.is_none() {
            // Over a cleared canvas, an unchanged pixel is transparent, and the
            // fill index is the transparent index, so every pixel keeps its
            // own value.
            debug_assert_eq!(transparent, self.fill);
            unsafe {
                std::ptr::copy_nonoverlapping(
                    after.as_ptr(),
                    self.output.add(self.position),
                    after.len(),
                )
            };
            self.position += after.len();
            self.last = after.last().copied().unwrap_or(self.last);
            return;
        }
        let canvas_lanes = u64::from(transparent) * BYTE_LANES;
        let fill_lanes = u64::from(self.fill) * BYTE_LANES;
        let mut column = 0usize;
        while column < after.len() {
            let mut scalar_end = column + 1;
            if column + 8 <= after.len() {
                let (old, new) = unsafe {
                    (
                        before.map_or(canvas_lanes, |before| load_u64(before.as_ptr().add(column))),
                        load_u64(after.as_ptr().add(column)),
                    )
                };
                let unchanged = zero_byte_lanes(old ^ new);
                let lanes = if unchanged == 0 {
                    Some(new)
                } else if unchanged == BYTE_LANES << 7 {
                    if self.last == self.fill {
                        Some(fill_lanes)
                    } else if new == u64::from(self.last) * BYTE_LANES {
                        Some(new)
                    } else {
                        None
                    }
                } else {
                    None
                };
                if let Some(lanes) = lanes {
                    unsafe {
                        std::ptr::write_unaligned(
                            self.output.add(self.position).cast::<u64>(),
                            lanes.to_le(),
                        )
                    };
                    self.last = (lanes >> 56) as u8;
                    self.position += 8;
                    column += 8;
                    continue;
                }
                scalar_end = column + 8;
            }
            while column < scalar_end {
                let new = after[column];
                let old = before.map_or(transparent, |before| before[column]);
                let value = if new != old || new == self.last {
                    new
                } else {
                    self.fill
                };
                unsafe { self.output.add(self.position).write(value) };
                self.last = value;
                self.position += 1;
                column += 1;
            }
        }
    }
}

/// Choose the minimum code size. Wider codes allow longer runs between
/// dictionary resets. Return the block length if the choice required a
/// count. We only need the winning width for a block shorter than `limit`.
fn choose_run_encoding(
    pixels: &[u8],
    palette_code_size: u8,
    run_codes: &mut [u16],
    limit: usize,
) -> (u8, Option<usize>) {
    if palette_code_size >= 8 || pixels.len() < 2 {
        return (palette_code_size, None);
    }
    let equal = count_equal_neighbors(pixels);
    // Runs average fewer than two pixels: wider codes would only add bits.
    if equal * 2 < pixels.len() {
        return (palette_code_size, None);
    }
    // On flat corpus images the best wider size was 7 bits below a 128-color
    // palette and 8 bits at 128 colors; intermediate sizes never won.
    let wide = if palette_code_size < 7 { 7 } else { 8 };
    // Runs average at least four pixels: the wider code always won there.
    if equal * 4 >= pixels.len() * 3 {
        return (wide, None);
    }
    // Each run needs at least one code. The literal writer uses the same
    // clear interval. One literal per run gives a lower bound that includes
    // the clear codes, end code and sub-block lengths.
    if literal_lzw_block_size(pixels.len() - equal, wide).unwrap_or(usize::MAX) >= limit {
        return (palette_code_size, None);
    }
    let narrow_bits = count_run_lzw_codes(pixels, palette_code_size, run_codes)
        * (usize::from(palette_code_size) + 1);
    let wide_bits = count_run_lzw_codes(pixels, wide, run_codes) * (usize::from(wide) + 1);
    if wide_bits < narrow_bits {
        (wide, Some(run_block_bytes(wide_bits)))
    } else {
        (palette_code_size, Some(run_block_bytes(narrow_bits)))
    }
}

/// Each run needs at least one data code. Include the clear codes, the
/// end code and the sub-block lengths. Stop when a prefix is already
/// too large to beat the current image.
#[inline(never)]
fn run_block_floor(pixels: &[u8], bits: u8, limit: usize) -> usize {
    if limit == usize::MAX {
        // The dictionary already lost. Compare the remaining streams.
        return 0;
    }
    let width = usize::from(bits) + 1;
    // Share one pixel between the two slices to count each pair once.
    let take = (limit as u64).saturating_mul(8).div_ceil(width as u64);
    let runs = if take + 1 < pixels.len() as u64 {
        let take = take as usize;
        let runs = take + 1 - count_equal_neighbors(&pixels[..=take]);
        if runs >= take {
            return limit;
        }
        runs + (pixels.len() - take - 1) - count_equal_neighbors(&pixels[take..])
    } else {
        pixels.len() - count_equal_neighbors(pixels)
    };
    let codes = runs + runs.div_ceil(RUN_LENGTH_LIMIT) + 1;
    let raw = (codes as u64 * width as u64).div_ceil(8) as usize;
    raw + raw.div_ceil(255) + 2
}

/// Number of pixels equal to the pixel before them.
fn count_equal_neighbors(pixels: &[u8]) -> usize {
    let pointer = pixels.as_ptr();
    let mut equal = 0usize;
    let mut position = 0usize;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::{
            i8x16_eq, i8x16_sub, u16x8_extadd_pairwise_u8x16, u32x4_extadd_pairwise_u16x8,
            u32x4_extract_lane, u8x16_splat, v128_load,
        };
        // Each equal pair adds one to its lane. Sum before any byte can wrap.
        while position + 17 <= pixels.len() {
            let stop = (pixels.len() - 1).min(position + 255 * 16);
            let mut lanes = u8x16_splat(0);
            while position + 16 <= stop {
                // SAFETY: Both 16-byte loads fit in the next 17 pixels.
                let same = unsafe {
                    let a = v128_load(pointer.add(position).cast());
                    let b = v128_load(pointer.add(position + 1).cast());
                    i8x16_eq(a, b)
                };
                lanes = i8x16_sub(lanes, same);
                position += 16;
            }
            let sum = u32x4_extadd_pairwise_u16x8(u16x8_extadd_pairwise_u8x16(lanes));
            equal += (u32x4_extract_lane::<0>(sum)
                + u32x4_extract_lane::<1>(sum)
                + u32x4_extract_lane::<2>(sum)
                + u32x4_extract_lane::<3>(sum)) as usize;
        }
    }
    while position + 9 <= pixels.len() {
        let (group, following) = unsafe {
            (
                load_u64(pointer.add(position)),
                load_u64(pointer.add(position + 1)),
            )
        };
        equal += zero_byte_lanes(group ^ following).count_ones() as usize;
        position += 8;
    }
    while position + 1 < pixels.len() {
        equal += usize::from(pixels[position] == pixels[position + 1]);
        position += 1;
    }
    equal
}

trait RunLzwSink {
    fn code(&mut self, code: u32);
    /// All eight bytes of `packed`, least significant first, as literals.
    fn eight_literals(&mut self, packed: u64);
    /// The first `count` (1..=8) bytes of `packed`, least significant first,
    /// as literal codes.
    fn literals(&mut self, packed: u64, count: usize);
}

struct CodeCounter {
    codes: usize,
}

impl RunLzwSink for CodeCounter {
    #[inline(always)]
    fn code(&mut self, _code: u32) {
        self.codes += 1;
    }

    #[inline(always)]
    fn eight_literals(&mut self, _packed: u64) {
        self.codes += 8;
    }

    #[inline(always)]
    fn literals(&mut self, _packed: u64, count: usize) {
        self.codes += count;
    }
}

struct CodeWriter {
    output: *mut u8,
    position: usize,
    bits: u64,
    bit_count: u32,
    code_size: u32,
}

impl CodeWriter {
    /// Store all pending bits and advance past each complete byte. The caller
    /// guarantees eight writable bytes at the current position.
    #[inline(always)]
    fn flush(&mut self) {
        unsafe {
            std::ptr::write_unaligned(
                self.output.add(self.position).cast::<u64>(),
                self.bits.to_le(),
            )
        };
        let bytes = self.bit_count >> 3;
        self.position += bytes as usize;
        self.bits >>= bytes * 8;
        self.bit_count &= 7;
    }
}

impl RunLzwSink for CodeWriter {
    #[inline(always)]
    fn code(&mut self, code: u32) {
        self.bits |= u64::from(code) << self.bit_count;
        self.bit_count += self.code_size;
        self.flush();
    }

    /// Eight 8- or 9-bit literals fill exactly 8 or 9 bytes, so they are
    /// written whole at any bit offset instead of code by code.
    #[inline(always)]
    fn eight_literals(&mut self, packed: u64) {
        let offset = self.bit_count;
        let (low, high, bytes) = match self.code_size {
            9 => {
                let first = expand_four_literal_codes_to_nine_bits(packed as u32);
                let second = expand_four_literal_codes_to_nine_bits((packed >> 32) as u32);
                (first | (second << 36), second >> 28, 9)
            }
            8 => (packed, 0, 8),
            _ => return self.literals(packed, 8),
        };
        // Bits shifted out of the first word; `>> 1 >> (63 - offset)` is a
        // shift by `64 - offset` that stays defined when the offset is zero.
        let carry = ((low >> 1) >> (63 - offset)) | (high << offset);
        unsafe {
            let output = self.output.add(self.position);
            std::ptr::write_unaligned(output.cast::<u64>(), (self.bits | (low << offset)).to_le());
            std::ptr::write_unaligned(output.add(8).cast::<u64>(), carry.to_le());
        }
        self.position += bytes;
        self.bits = if bytes == 9 { carry >> 8 } else { carry };
    }

    #[inline(always)]
    fn literals(&mut self, packed: u64, count: usize) {
        debug_assert!((1..=8).contains(&count));
        if self.code_size == 9 {
            let low = expand_four_literal_codes_to_nine_bits(packed as u32);
            let first = count.min(4) as u32 * 9;
            self.bits |= (low & ((1u64 << first) - 1)) << self.bit_count;
            self.bit_count += first;
            self.flush();
            if count > 4 {
                let high = expand_four_literal_codes_to_nine_bits((packed >> 32) as u32);
                let second = (count - 4) as u32 * 9;
                self.bits |= (high & ((1u64 << second) - 1)) << self.bit_count;
                self.bit_count += second;
                self.flush();
            }
        } else {
            for lane in 0..count {
                self.bits |= ((packed >> (lane * 8)) & 0xff) << self.bit_count;
                self.bit_count += self.code_size;
                if lane == 3 {
                    self.flush();
                }
            }
            self.flush();
        }
    }
}

fn count_run_lzw_codes(pixels: &[u8], minimum_code_size: u8, run_codes: &mut [u16]) -> usize {
    let mut counter = CodeCounter { codes: 0 };
    run_lzw_codes(pixels, minimum_code_size, run_codes, &mut counter);
    counter.codes
}

/// Include the code size, sub-block lengths and terminator.
fn run_block_bytes(bits: usize) -> usize {
    let raw = bits.div_ceil(8);
    1 + raw + raw.div_ceil(255) + 1
}

/// Return the width and length only for a block shorter than `limit`.
fn shorter_run_image(
    pixels: &[u8],
    palette_code_size: u8,
    run_codes: &mut [u16],
    limit: usize,
) -> Option<(u8, usize)> {
    let (mut width, counted) = choose_run_encoding(pixels, palette_code_size, run_codes, limit);
    let mut measure = |size| {
        run_block_bytes(count_run_lzw_codes(pixels, size, run_codes) * (usize::from(size) + 1))
    };
    let mut length = counted.unwrap_or_else(|| measure(width));
    if width != palette_code_size
        && length > literal_lzw_block_size(pixels.len(), palette_code_size).unwrap_or(usize::MAX)
    {
        width = palette_code_size;
        length = measure(width);
    }
    (length < limit).then_some((width, length))
}

/// Append the run-aware image-data block at its best code size.
fn write_run_lzw_image_best(
    output: &mut Vec<u8>,
    pixels: &[u8],
    palette_code_size: u8,
    run_codes: &mut [u16],
) {
    let (code_size, _) = choose_run_encoding(pixels, palette_code_size, run_codes, usize::MAX);
    let image_start = output.len();
    write_run_lzw_image(output, pixels, code_size, run_codes);
    // The wider-code choice is a heuristic; never let it lose to the literal
    // stream at the palette's own code size.
    if code_size != palette_code_size
        && output.len() - image_start
            > literal_lzw_block_size(pixels.len(), palette_code_size).unwrap_or(usize::MAX)
    {
        output.truncate(image_start);
        write_run_lzw_image(output, pixels, palette_code_size, run_codes);
    }
}

/// Use the same table for indexed rectangles and complete animations.
pub(crate) fn write_indexed_runs(output: &mut Vec<u8>, pixels: &[u8], bits: u8) {
    REUSABLE_COMPACT_SCRATCH.with(|scratch| {
        let mut scratch = scratch.borrow_mut();
        scratch.run_codes.resize(RUN_CODE_TABLE_LEN, 0);
        write_run_lzw_image(output, pixels, bits, &mut scratch.run_codes);
    });
}

/// Append one complete image-data block: minimum code size, sub-blocks, and
/// the block terminator.
pub(crate) fn write_run_lzw_image(
    output: &mut Vec<u8>,
    pixels: &[u8],
    minimum_code_size: u8,
    run_codes: &mut [u16],
) {
    debug_assert!((2..=8).contains(&minimum_code_size));
    debug_assert!(run_codes.len() >= RUN_CODE_TABLE_LEN);
    output.push(minimum_code_size);
    // Leave one byte for the length of the first block.
    let start = output.len() + 1;
    let code_size = u32::from(minimum_code_size) + 1;
    // No stream needs more codes than the literal stream: one per pixel, one
    // clear per full interval, and the end code.
    let interval = (1usize << minimum_code_size) - 2;
    let max_codes = pixels.len() + pixels.len().div_ceil(interval) + 2;
    let max_bytes = packed_code_bytes(max_codes, code_size as usize);
    let max_framed = max_bytes + max_bytes.div_ceil(255) + 1;
    output.reserve(max_framed.max(max_bytes + 8) + 8);
    let mut writer = CodeWriter {
        output: output.as_mut_ptr(),
        position: start,
        bits: 0,
        bit_count: 0,
        code_size,
    };
    run_lzw_codes(pixels, minimum_code_size, run_codes, &mut writer);
    if writer.bit_count > 0 {
        writer.position += 1;
    }
    // SAFETY: The writer filled the raw stream within the reserved space.
    unsafe { frame_sub_blocks(output, start, writer.position - start) };
}

#[inline(always)]
pub(crate) fn run_end(pixels: &[u8], start: usize, value: u8) -> usize {
    let length = pixels.len();
    let pointer = pixels.as_ptr();
    let lanes = u64::from(value) * BYTE_LANES;
    let mut position = start + 1;
    while position + 8 <= length {
        let difference = unsafe { load_u64(pointer.add(position)) } ^ lanes;
        if difference != 0 {
            return position + difference.trailing_zeros() as usize / 8;
        }
        position += 8;
    }
    while position < length && pixels[position] == value {
        position += 1;
    }
    position
}

/// Shortest run the grouped fast path hands to the run-code machinery.
/// Shorter runs are emitted as literals together with their neighbors. On the
/// corpus this kept most pixels on the bulk literal path: coding runs of two
/// made MakeEmoji 16% smaller but its emission about 2.4 times slower.
const MIN_CODED_RUN: usize = 4;

/// Emit the fixed-width code stream for one image. The decoder adds the entry
/// `previous string + first byte of the current string` for every code except
/// the first after a clear, so the writer mirrors that bookkeeping exactly and
/// clears just before the entry count would widen the code.
#[inline(always)]
fn run_lzw_codes<S: RunLzwSink>(
    pixels: &[u8],
    minimum_code_size: u8,
    run_codes: &mut [u16],
    sink: &mut S,
) {
    let clear = 1u32 << minimum_code_size;
    let first_entry = clear + 2;
    let entry_limit = (1u32 << (minimum_code_size + 1)) - 1;
    let mut longest_run = [1u8; 256];
    // The first data code after a clear creates no entry. Start one
    // position earlier so every data code uses the same increment.
    let mut next_entry = first_entry - 1;
    let length = pixels.len();
    let pointer = pixels.as_ptr();
    sink.code(clear);
    let mut position = 0usize;
    while position < length {
        // Emit the next eight pixels as literals up to the first run of at
        // least MIN_CODED_RUN equal pixels. Literal codes are always valid; the
        // entries they create are simply not tracked for reuse. A run that
        // starts in the last lanes is found from the next group instead.
        let mut end = 0usize;
        if position != 0 && position + 9 <= length {
            let (group, following) = unsafe {
                (
                    load_u64(pointer.add(position)),
                    load_u64(pointer.add(position + 1)),
                )
            };
            let equal = zero_byte_lanes(group ^ following);
            // Lanes where MIN_CODED_RUN equal pixels begin: three equal pairs.
            let starts = equal & (equal >> 8) & (equal >> 16);
            if starts == 0 {
                // Keep the common all-singleton step a fixed stride so the
                // next group's loads do not wait on this group's bit math.
                if next_entry + 8 <= entry_limit {
                    sink.eight_literals(group);
                    next_entry += 8;
                    position += 8;
                    continue;
                }
            } else {
                let literals = (starts.trailing_zeros() / 8) as usize;
                if next_entry + literals as u32 <= entry_limit {
                    if literals > 0 {
                        sink.literals(group, literals);
                        next_entry += literals as u32;
                    }
                    // The run ends at the next unequal pair in this group, or
                    // continues past it.
                    let differ = !equal & !(u64::MAX >> (63 - literals * 8)) & (BYTE_LANES << 7);
                    end = if differ == 0 {
                        run_end(pixels, position + 8, group.to_le_bytes()[7])
                    } else {
                        position + differ.trailing_zeros() as usize / 8 + 1
                    };
                    position += literals;
                }
            }
        }
        let value = unsafe { *pointer.add(position) };
        if end <= position {
            end = run_end(pixels, position, value);
        }
        let mut remaining = end - position;
        position = end;
        let column = usize::from(value);
        let mut longest = usize::from(longest_run[column]);
        let mut continuing = false;
        while remaining > 0 {
            if next_entry == entry_limit {
                sink.code(clear);
                next_entry = first_entry - 1;
                longest_run = [1u8; 256];
                longest = 1;
            } else if continuing {
                // A shorter code would have finished the run. The previous
                // code used the full length, so the decoder can extend it.
                debug_assert!(longest < RUN_LENGTH_LIMIT);
                longest += 1;
                run_codes[longest * RUN_CODE_STRIDE + column] = next_entry as u16;
                longest_run[column] = longest as u8;
            }
            let run = remaining.min(longest);
            sink.code(if run == 1 {
                u32::from(value)
            } else {
                u32::from(run_codes[run * RUN_CODE_STRIDE + column])
            });
            next_entry += 1;
            remaining -= run;
            continuing = true;
        }
    }
    sink.code(clear + 1);
}

/// Compile the compact writer during explicit Wasm initialization without
/// touching image-derived state.
pub(crate) fn prepare_compact_code() -> usize {
    let mut run_codes = [0u16; 0];
    let empty = std::hint::black_box(&[][..]);
    let mut plans = Vec::new();
    plan_frames(&mut plans, empty, 1, 1, 0, None, false);
    let count = count_run_lzw_codes(empty, 8, &mut run_codes);
    let encoded = encode_indexed_gif_compact(
        Vec::new(),
        empty,
        1,
        1,
        0,
        &[],
        DelaySource::Constant(0),
        0,
        None,
        CompactOptions::default(),
    );
    count ^ usize::from(encoded.is_ok()) ^ plans.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode_image(encoded: &[u8], pixel_count: usize) -> Vec<u8> {
        let minimum_code_size = encoded[0];
        let mut data = Vec::new();
        collect_image_data_into(encoded, 0, &mut data).unwrap();
        let mut output = vec![0u8; pixel_count];
        lzw_decode_to_indices_direct(minimum_code_size, &data, &mut output).unwrap();
        output
    }

    fn literal_length(pixels: usize, minimum_code_size: u8) -> usize {
        literal_lzw_block_size(pixels, minimum_code_size).unwrap()
    }

    fn table() -> Vec<u16> {
        vec![0; RUN_CODE_TABLE_LEN]
    }

    fn round_trip(pixels: &[u8], minimum_code_size: u8) -> usize {
        let mut encoded = Vec::new();
        write_run_lzw_image(&mut encoded, pixels, minimum_code_size, &mut table());
        assert_eq!(
            decode_image(&encoded, pixels.len()),
            pixels,
            "code size {minimum_code_size}"
        );
        let expected_codes = count_run_lzw_codes(pixels, minimum_code_size, &mut table());
        let raw = (expected_codes * (usize::from(minimum_code_size) + 1)).div_ceil(8);
        assert_eq!(encoded.len(), 1 + raw + raw.div_ceil(255) + 1);
        assert!(encoded.len() <= literal_length(pixels.len(), minimum_code_size));
        encoded.len()
    }

    fn xorshift(state: &mut u32) -> u32 {
        *state ^= *state << 13;
        *state ^= *state >> 17;
        *state ^= *state << 5;
        *state
    }

    #[test]
    fn local_palette_images_keep_the_shorter_stream_at_each_code_size() {
        let mut seed = 0x9e37_79b9;
        for bits in 2..=8 {
            let colors = 1usize << bits;
            let mask = (colors - 1) as u8;
            let pattern: Vec<_> = (0..16384).map(|i| (i as u8) & mask).collect();
            let noise: Vec<_> = (0..16384)
                .map(|_| xorshift(&mut seed) as u8 & mask)
                .collect();
            for image in [&pattern, &noise] {
                let mut literal = Vec::new();
                encode_indexed_literal_lzw_direct_to(&mut literal, image, bits, colors).unwrap();
                let mut fastest = Vec::new();
                write_local_palette_image(&mut fastest, image, bits, colors, false).unwrap();
                assert_eq!(fastest, literal);
                let mut smallest = Vec::new();
                write_local_palette_image(&mut smallest, image, bits, colors, true).unwrap();
                assert!(smallest.len() <= fastest.len());
                assert_eq!(decode_image(&smallest, image.len()), *image);
                if image == &pattern {
                    assert!(smallest.len() < fastest.len() / 2);
                } else if bits == 8 {
                    assert_eq!(smallest, fastest);
                }
            }
        }
    }

    #[test]
    fn a_run_starts_over_after_each_dictionary_clear() {
        for bits in 2..=8 {
            let interval = (1usize << bits) - 2;
            // A single color produces codes for 1, 2, ... interval pixels.
            let full = interval * (interval + 1) / 2;
            let pixels = vec![(interval + 1) as u8; full * 2 + 1];
            let mut codes = table();
            for n in 1..=2 {
                let length = full * n;
                let count = n * (interval + 1) + 1;
                assert_eq!(
                    count_run_lzw_codes(&pixels[..length], bits, &mut codes),
                    count
                );
                // One more pixel needs another clear and a literal.
                assert_eq!(
                    count_run_lzw_codes(&pixels[..=length], bits, &mut codes),
                    count + 2
                );
                round_trip(&pixels[..=length], bits);
            }
        }
    }

    #[test]
    fn run_codes_round_trip_every_code_size_and_run_shape() {
        let mut state = 0x9e37_79b9u32;
        for minimum_code_size in 2..=8u8 {
            let colors = 1u32 << minimum_code_size;
            for case in 0..40 {
                let length = 1 + (xorshift(&mut state) % 5000) as usize;
                let mean_run = 1 + case % 9 * 7;
                let mut pixels = Vec::with_capacity(length);
                while pixels.len() < length {
                    let value = (xorshift(&mut state) % colors) as u8;
                    let run = 1 + (xorshift(&mut state) as usize % (mean_run * 2));
                    pixels.extend(std::iter::repeat_n(value, run.min(length - pixels.len())));
                }
                round_trip(&pixels, minimum_code_size);
            }
            round_trip(&[0], minimum_code_size);
            round_trip(&vec![1; 70_000], minimum_code_size);
            let alternating: Vec<u8> = (0..4097).map(|index| (index & 1) as u8).collect();
            round_trip(&alternating, minimum_code_size);
        }
    }

    fn dictionary_round_trip(pixels: &[u8], minimum_code_size: u8) -> usize {
        let mut encoded = Vec::new();
        let mut table = vec![0u32; DICTIONARY_SLOTS];
        assert!(write_dictionary_lzw_image(
            &mut encoded,
            pixels,
            minimum_code_size,
            &mut table,
            false
        ));
        assert_eq!(
            decode_image(&encoded, pixels.len()),
            pixels,
            "dictionary LZW, code size {minimum_code_size}"
        );
        encoded.len()
    }

    #[test]
    fn one_pixel_uses_the_shortest_valid_codes() {
        for index in 0..=u8::MAX {
            let mut bytes = Vec::new();
            write_pixel(&mut bytes, index);
            assert_eq!(decode_image(&bytes, 1), [index]);
            let size = match index {
                0..=15 => 5,
                16..=127 => 6,
                _ => 7,
            };
            assert_eq!(bytes.len(), size);
        }
    }

    #[test]
    fn dictionary_extends_partial_and_complete_initial_runs() {
        // Triangular lengths terminate a phrase. The adjacent lengths leave
        // a partial phrase on either side of that boundary.
        for depth in 2..=8 {
            let high = ((1u16 << depth) - 1) as u8;
            for phrases in [11usize, 14, 16, 30, 62, 126, 254, 510] {
                let length = phrases * (phrases + 1) / 2;
                for size in [length - 1, length, length + 1] {
                    let mut data = vec![high; size];
                    dictionary_round_trip(&data, depth);
                    data.extend([0, high, high, 0, high, high, high, 1, 0]);
                    dictionary_round_trip(&data, depth);
                }
            }
        }
    }

    #[test]
    fn dictionary_lzw_round_trips_every_code_size_and_resets() {
        let mut state = 0x2545_f491u32;
        for minimum_code_size in 2..=8u8 {
            let colors = 1u32 << minimum_code_size;
            for case in 0..30 {
                // Long inputs fill the 4,096-entry dictionary and force clears.
                let length = 1 + (xorshift(&mut state) % 40_000) as usize;
                let mean_run = 1 + case % 6 * 5;
                let mut pixels = Vec::with_capacity(length);
                while pixels.len() < length {
                    let value = (xorshift(&mut state) % colors) as u8;
                    let run = 1 + (xorshift(&mut state) as usize % (mean_run * 2));
                    pixels.extend(std::iter::repeat_n(value, run.min(length - pixels.len())));
                }
                dictionary_round_trip(&pixels, minimum_code_size);
            }
            dictionary_round_trip(&[0], minimum_code_size);
            dictionary_round_trip(&vec![1; 70_000], minimum_code_size);
        }
    }

    #[test]
    fn dictionary_stops_only_after_losing_to_the_literal_bound() {
        let mut state = 7u32;
        let mut scratch = vec![0u32; DICTIONARY_SLOTS];
        for bits in 2..=8 {
            let colors = 1 << bits;
            let pixels: Vec<u8> = (0..32_768)
                .map(|_| (xorshift(&mut state) % colors) as u8)
                .collect();
            let mut reference = Vec::new();
            assert!(write_dictionary_lzw_image(
                &mut reference,
                &pixels,
                bits,
                &mut scratch,
                false
            ));
            let mut output = vec![1, 2, 3];
            if write_dictionary_lzw_image(&mut output, &pixels, bits, &mut scratch, true) {
                assert_eq!(&output[3..], reference);
                assert_ne!(
                    bits, 8,
                    "noise should exceed the bound before the last clear"
                );
            } else {
                assert_eq!(output, [1, 2, 3]);
                assert!(reference.len() > literal_length(pixels.len(), bits));
            }
        }
    }

    #[test]
    fn noisy_frames_use_the_exact_run_stream_when_dictionary_loses() {
        let mut state = 7u32;
        let noise: Vec<u8> = (0..128 * 128).map(|_| xorshift(&mut state) as u8).collect();
        let palette: Vec<u32> = (0..256).collect();
        let encode = |smallest| {
            encode_indexed_gif_compact(
                Vec::new(),
                &noise,
                128,
                128,
                1,
                &palette,
                DelaySource::Constant(4),
                0,
                None,
                CompactOptions {
                    independent_frames: false,
                    smallest,
                    nearest: false,
                },
            )
            .unwrap()
        };
        assert!(dictionary_round_trip(&noise, 8) > literal_length(noise.len(), 8));
        assert_eq!(encode(true), encode(false));
    }

    #[test]
    fn dictionary_lzw_beats_run_codes_on_repeated_patterns() {
        // A repeating multi-color pattern has no runs for the run-aware
        // writer, but LZW learns it.
        let pattern: Vec<u8> = (0..128 * 128).map(|index| (index % 7 * 31) as u8).collect();
        assert!(dictionary_round_trip(&pattern, 8) * 4 < round_trip(&pattern, 8));
    }

    #[test]
    fn run_codes_shrink_flat_images_and_never_grow_noise() {
        let flat = vec![3u8; 128 * 128];
        assert!(round_trip(&flat, 8) * 50 < literal_length(flat.len(), 8));
        let mut state = 7u32;
        let noise: Vec<u8> = (0..128 * 128).map(|_| xorshift(&mut state) as u8).collect();
        assert!(round_trip(&noise, 8) <= literal_length(noise.len(), 8));
    }

    #[test]
    fn run_size_limit_matches_the_written_block() {
        let mut codes = table();
        for bits in 2..=8 {
            let mask = (1usize << bits) - 1;
            for run in [1, 2, 3, 4, 9, 257] {
                let pixels: Vec<u8> = (0..4097).map(|i| ((i / run) & mask) as u8).collect();
                for n in [
                    1,
                    17,
                    126,
                    253,
                    254,
                    255,
                    256,
                    512,
                    4080,
                    4081,
                    pixels.len(),
                ] {
                    let image = &pixels[..n];
                    let mut expected = Vec::new();
                    write_run_lzw_image_best(&mut expected, image, bits, &mut codes);
                    let len = expected.len();
                    for limit in [1, len - 1, len, len + 1, usize::MAX] {
                        assert!(run_block_floor(image, bits, limit) <= len);
                    }
                    // A tie keeps the existing stream. A one-byte saving must
                    // select the same width and length as the actual writer.
                    for limit in [1, len - 1, len] {
                        assert_eq!(shorter_run_image(image, bits, &mut codes, limit), None);
                    }
                    assert_eq!(
                        shorter_run_image(image, bits, &mut codes, len + 1),
                        Some((expected[0], len))
                    );
                }
            }
        }
    }

    #[test]
    fn wider_codes_are_chosen_only_when_they_shrink_the_stream() {
        let mut flat = vec![0u8; 64 * 64];
        flat[100] = 1;
        let (chosen, _) = choose_run_encoding(&flat, 2, &mut table(), usize::MAX);
        assert!(chosen > 2);
        let bits =
            |size: u8| count_run_lzw_codes(&flat, size, &mut table()) * (usize::from(size) + 1);
        assert!(bits(chosen) < bits(2));
        let mut state = 11u32;
        let noise: Vec<u8> = (0..4096)
            .map(|_| (xorshift(&mut state) & 3) as u8)
            .collect();
        assert_eq!(
            choose_run_encoding(&noise, 2, &mut table(), usize::MAX).0,
            2
        );
    }

    #[cfg(not(feature = "encode-only"))]
    fn composite(encoded: &[u8]) -> Vec<u32> {
        let metadata = parse_metadata(encoded).unwrap();
        let requested = vec![1u8; metadata.frames.len()];
        prepare_composited_frames_inner(encoded, &metadata, &requested, PixelFormat::Rgba).unwrap()
    }

    #[cfg(not(feature = "encode-only"))]
    fn check_loop(encoded: &[u8], expected: &[u32]) {
        // Repeat the image blocks without resetting the canvas at the loop boundary.
        let mut metadata = parse_metadata(encoded).unwrap();
        metadata
            .frames
            .extend(parse_metadata(encoded).unwrap().frames);
        let decoded =
            prepare_all_composited_frames_inner(encoded, &metadata, PixelFormat::Rgba).unwrap();
        assert_eq!(&decoded[..expected.len()], expected);
        assert_eq!(&decoded[expected.len()..], expected);
    }

    #[cfg(not(feature = "encode-only"))]
    fn expected_frames(indices: &[u8], palette: &[u32], transparent: Option<u8>) -> Vec<u32> {
        indices
            .iter()
            .map(|&index| {
                if Some(index) == transparent {
                    0
                } else {
                    let rgb = palette[usize::from(index)];
                    0xff00_0000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >> 16) & 0xff)
                }
            })
            .collect()
    }

    #[cfg(not(feature = "encode-only"))]
    fn check_animation(
        indices: &[u8],
        width: u16,
        height: u16,
        frame_count: usize,
        palette: &[u32],
        transparent: Option<u8>,
    ) -> (usize, usize) {
        let expected = expected_frames(indices, palette, transparent);
        let mut lengths = [0usize; 2];
        for (slot, independent) in [false, true].into_iter().enumerate() {
            let encode = |smallest| {
                encode_indexed_gif_compact(
                    Vec::new(),
                    indices,
                    width,
                    height,
                    frame_count,
                    palette,
                    DelaySource::Constant(4),
                    0,
                    transparent,
                    CompactOptions {
                        independent_frames: independent,
                        smallest,
                        nearest: false,
                    },
                )
                .unwrap()
            };
            let encoded = encode(false);
            check_loop(&encoded, &expected);
            let smallest = encode(true);
            check_loop(&smallest, &expected);
            assert!(
                smallest.len() <= encoded.len(),
                "smallest grew, independent={independent}"
            );
            let literal = encode_indexed_literal_gif_inner(
                indices,
                width,
                height,
                frame_count,
                palette,
                DelaySource::Constant(4),
                0,
                transparent,
            )
            .unwrap();
            assert_eq!(composite(&literal), expected);
            if independent {
                let metadata = parse_metadata(&encoded).unwrap();
                for frame in &metadata.frames {
                    assert_eq!((frame.x, frame.y), (0, 0));
                    assert_eq!((frame.width, frame.height), (width, height));
                }
            }
            lengths[slot] = encoded.len();
        }
        (lengths[0], lengths[1])
    }

    #[cfg(not(feature = "encode-only"))]
    #[test]
    fn blinking_overlay_restores_the_canvas_and_preserves_loop_timing() {
        let width = 32;
        let height = 16;
        let mut base = vec![3u8; width * height];
        for y in 3..13 {
            for x in 5..27 {
                base[y * width + x] = ((x + y) % 2) as u8;
            }
        }
        let mut overlay = base.clone();
        for row in overlay.chunks_exact_mut(width).take(12) {
            row[2..17].fill(2);
        }
        let opaque = vec![1u8; width * height];
        let indices = [&base[..], &overlay, &base, &overlay, &base, &opaque].concat();
        let palette = [0xff0000, 0x00ff00, 0x0000ff, 0];
        let delays = [0, 11, 4, 9, 17, 5];
        for smallest in [false, true] {
            let encoded = encode_indexed_gif_compact(
                Vec::new(),
                &indices,
                width as u16,
                height as u16,
                delays.len(),
                &palette,
                DelaySource::PerFrame(&delays),
                3,
                Some(3),
                CompactOptions {
                    independent_frames: false,
                    smallest,
                    nearest: false,
                },
            )
            .unwrap();
            let metadata = parse_metadata(&encoded).unwrap();
            assert_eq!(metadata.loop_count, Some(3));
            let frames = &metadata.frames;
            assert_eq!(
                frames.iter().map(|frame| frame.delay).collect::<Vec<_>>(),
                delays
            );
            assert_eq!(
                (frames[0].x, frames[0].y, frames[0].width, frames[0].height),
                (5, 3, 22, 10)
            );
            for index in [1, 3] {
                assert_eq!(frames[index].disposal, 3);
                assert_eq!((frames[index + 1].width, frames[index + 1].height), (1, 1));
            }
            assert_eq!(frames[5].disposal, 2);
            check_loop(&encoded, &expected_frames(&indices, &palette, Some(3)));
        }
    }

    #[cfg(not(feature = "encode-only"))]
    #[test]
    fn repeated_overlays_keep_the_frame_after_a_one_pixel_hold() {
        let palette: Vec<_> = (0..8).map(|i| 0x121212 * i).collect();
        let mut indices = vec![7; 37 * 21 * 11];
        for (i, frame) in indices.chunks_exact_mut(37 * 21).enumerate() {
            if i % 2 == 0 {
                continue;
            }
            for y in 4..19 {
                for x in 3..31 {
                    frame[y * 37 + x] = ((x + y) % 7) as u8;
                }
            }
            // One overlay has the same bounds but a different interior.
            if i == 7 {
                frame[11 * 37 + 10] = 6;
            }
        }
        check_animation(&indices, 37, 21, 11, &palette, None);
        check_animation(&indices, 37, 21, 11, &palette, Some(7));
    }

    #[cfg(not(feature = "encode-only"))]
    #[test]
    fn frame_restoration_preserves_required_clears() {
        let palette = [0xff0000, 0x00ff00, 0x0000ff, 0];
        let clear = [3u8; 32];
        let base = [1u8; 32];
        let overlay = [2u8; 32];
        // Clearing the first A changes the canvas B would restore.
        check_animation(&[base, clear, base].concat(), 8, 4, 3, &palette, Some(3));
        // Clearing the returning A is necessary for the next frame or loop.
        for indices in [[base, overlay, base, clear], [clear, base, overlay, base]] {
            check_animation(&indices.concat(), 8, 4, 4, &palette, Some(3));
        }
    }

    #[cfg(not(feature = "encode-only"))]
    #[test]
    fn differenced_frames_composite_exactly() {
        let palette: Vec<u32> = (0..7u32).map(|index| index * 0x0024_1a0f).collect();
        let (width, height, frame_count) = (37u16, 23u16, 9usize);
        let frame_len = usize::from(width) * usize::from(height);
        let mut state = 99u32;
        for transparent in [None, Some(6u8)] {
            for trial in 0..200 {
                let mut indices = vec![0u8; frame_len * frame_count];
                let background = (xorshift(&mut state) % 6) as u8;
                indices[..frame_len].fill(background);
                for frame in 0..frame_count {
                    if frame > 0 {
                        indices.copy_within(
                            (frame - 1) * frame_len..frame * frame_len,
                            frame * frame_len,
                        );
                    }
                    // Move a few rectangles, sometimes revealing transparency.
                    for _ in 0..(xorshift(&mut state) % 4) {
                        let x = xorshift(&mut state) as usize % usize::from(width);
                        let y = xorshift(&mut state) as usize % usize::from(height);
                        let w = 1 + xorshift(&mut state) as usize % 12;
                        let h = 1 + xorshift(&mut state) as usize % 8;
                        let mut value = (xorshift(&mut state) % 7) as u8;
                        if transparent.is_none() && value == 6 {
                            value = 5;
                        }
                        for row in y..(y + h).min(usize::from(height)) {
                            for column in x..(x + w).min(usize::from(width)) {
                                indices[frame * frame_len + row * usize::from(width) + column] =
                                    value;
                            }
                        }
                    }
                    if trial % 5 == 0 && frame == 4 {
                        let start = frame * frame_len;
                        indices[start..start + frame_len].fill(transparent.unwrap_or(2));
                    }
                }
                check_animation(&indices, width, height, frame_count, &palette, transparent);
            }
        }
    }

    #[test]
    fn clear_and_change_bounds_match_individual_pixels() {
        let mut seed = 0x3913bf72;
        for width in [1, 3, 5, 7, 8, 9, 15, 16, 17, 23, 31, 32, 33, 79] {
            let height = 9;
            let full = FramePlan::full(width, height).rect;
            for transparent in [0, 1, 127, 255] {
                for trial in 0..32 {
                    let mut before = vec![0; width * height];
                    let mut after = before.clone();
                    let mut changed = None;
                    let mut cleared = None;
                    for i in 0..before.len() {
                        let value = xorshift(&mut seed);
                        let color = if value & 7 == 0 {
                            transparent
                        } else {
                            (value >> 8) as u8
                        };
                        before[i] = color;
                        after[i] = match value % 16 {
                            0..=2 if trial > 0 => (value >> 16) as u8,
                            3..=4 if trial > 16 => transparent,
                            _ => color,
                        };
                        if before[i] != after[i] {
                            let (row, x) = (i / width, i % width);
                            include(&mut changed, row, x, x);
                            if after[i] == transparent {
                                include(&mut cleared, row, x, x);
                            }
                        }
                    }
                    let (bounds, clear) =
                        changed_and_cleared(&before, &after, width, transparent, None);
                    assert_eq!((bounds, clear), (changed, cleared));
                    let fixed =
                        changed_and_cleared(&before, &after, width, transparent, Some(full));
                    assert_eq!(
                        fixed,
                        if cleared.is_some() {
                            (None, Some(full))
                        } else {
                            (changed, None)
                        }
                    );
                }
            }
        }
    }

    #[test]
    fn loop_clear_bounds_account_for_the_last_canvas() {
        let mut plans = Vec::new();
        let mut first = [3u8; 51];
        let mut last = first;
        first[0] = 0;
        last[20] = 1;
        last[50] = 2;

        // Frame zero clears the canvas. All opaque pixels are inside
        // the last image, even when the image covers part of a row.
        for clear in [true, false] {
            if !clear {
                first[20] = 0;
                first[50] = 0;
            }
            plan_frames(
                &mut plans,
                &[first, last].concat(),
                17,
                3,
                2,
                Some(3),
                false,
            );
            assert!(!plans[1].delta);
            assert_eq!(plans[1].disposal, if clear { 2 } else { 1 });
            assert_eq!(
                plans[1].rect,
                Rect {
                    left: 3,
                    right: 16,
                    top: 1,
                    bottom: 2
                }
            );
        }

        // The last image changes one pixel. It must also clear the two
        // pixels from the preceding image before the loop repeats.
        let blank = [3u8; 51];
        let mut update = last;
        update[27] = 1;
        plan_frames(
            &mut plans,
            &[blank, last, update].concat(),
            17,
            3,
            3,
            Some(3),
            false,
        );
        assert!(plans[2].delta);
        assert_eq!(plans[2].disposal, 2);
        assert_eq!(plans[2].rect, plans[1].rect);
    }

    #[test]
    fn opposite_corners_bound_the_full_canvas() {
        for (width, height) in [(1, 1), (1, 9), (9, 1), (17, 13)] {
            let n = usize::from(width) * usize::from(height);
            let mut stream = vec![0; 2 * n];
            stream[n] = 1;
            stream[2 * n - 1] = 1;
            let mut plans = Vec::new();
            plan_frames(&mut plans, &stream, width, height, 2, None, false);
            assert!(plans[1].covers(usize::from(width), usize::from(height)));
            // A change at just one corner still permits a one-pixel crop.
            if n > 1 {
                stream[2 * n - 1] = 0;
                plan_frames(&mut plans, &stream, width, height, 2, None, false);
                assert_eq!(plans[1].rect, Rect::PIXEL);
            }
        }
    }

    #[cfg(not(feature = "encode-only"))]
    #[test]
    fn a_clear_canvas_can_be_reused_until_a_frame_keeps_pixels() {
        let palette = [0xff0000, 0x00ff00, 0x0000ff, 0];
        let mut frames = [[3u8; 32]; 5];
        frames[0][1] = 0;
        frames[1][11] = 1;
        frames[1][20] = 2;
        frames[2][24] = 0;
        frames[3][24] = 0;
        frames[3][31] = 1;
        // Clear the retained pixel before the last frame starts.
        let stream = frames.concat();
        let mut plans = Vec::new();
        plan_frames(&mut plans, &stream, 8, 4, 5, Some(3), false);
        assert_eq!(plans[1].rect.width(), 2);
        assert_eq!(plans[1].rect.height(), 2);
        assert!(!plans[1].delta);
        assert!(!plans[2].delta);
        assert!(plans[3].delta);
        assert_eq!(plans[3].rect.width(), 8);
        assert_eq!(plans[3].disposal, 2);
        check_animation(&stream, 8, 4, frames.len(), &palette, Some(3));
    }

    #[cfg(not(feature = "encode-only"))]
    #[test]
    fn sprites_moving_over_transparency_clear_only_their_area() {
        let palette: Vec<u32> = (0..4u32).map(|index| index * 0x0050_3010).collect();
        let transparent = Some(3u8);
        let (width, height, frame_count) = (96u16, 64u16, 10usize);
        let frame_len = usize::from(width) * usize::from(height);
        let mut indices = vec![3u8; frame_len * frame_count];
        for frame in 0..frame_count {
            for row in 20..36 {
                for column in frame * 6..frame * 6 + 16 {
                    indices[frame * frame_len + row * usize::from(width) + column] =
                        ((row + column) % 3) as u8;
                }
            }
        }
        let (differenced, independent) =
            check_animation(&indices, width, height, frame_count, &palette, transparent);
        assert!(
            differenced * 2 < independent,
            "{differenced} vs {independent}"
        );
        let encoded = encode_indexed_gif_compact(
            Vec::new(),
            &indices,
            width,
            height,
            frame_count,
            &palette,
            DelaySource::Constant(4),
            0,
            transparent,
            CompactOptions::default(),
        )
        .unwrap();
        // Later frames stay near the sprite instead of covering the canvas.
        let metadata = parse_metadata(&encoded).unwrap();
        for frame in &metadata.frames[1..] {
            assert!(frame.width < width / 2, "{} px wide", frame.width);
        }
    }

    #[cfg(not(feature = "encode-only"))]
    #[test]
    fn differencing_shrinks_static_backgrounds() {
        let palette: Vec<u32> = (0..4u32).map(|index| index * 0x0040_3020).collect();
        let (width, height, frame_count) = (128u16, 128u16, 12usize);
        let frame_len = usize::from(width) * usize::from(height);
        let mut indices = vec![0u8; frame_len * frame_count];
        for frame in 0..frame_count {
            for row in 0..usize::from(height) {
                for column in 0..usize::from(width) {
                    let moving =
                        column >= frame * 8 && column < frame * 8 + 12 && (56..68).contains(&row);
                    let grid = column % 16 == 0 || row % 16 == 0;
                    indices[frame * frame_len + row * usize::from(width) + column] = if moving {
                        2
                    } else if grid {
                        1
                    } else {
                        0
                    };
                }
            }
        }
        let (differenced, independent) =
            check_animation(&indices, width, height, frame_count, &palette, None);
        assert!(
            differenced * 3 < independent,
            "{differenced} vs {independent}"
        );
    }
}

//! Mapping RGBA pixels through a quality plan to palette indices.

use super::*;

#[inline(always)]
pub(crate) fn exact_palette_index_packed(
    mapper: &PaletteMapper<'_>,
    packed: u32,
) -> Result<u8, String> {
    mapper
        .exact_index(packed as u8, (packed >> 8) as u8, (packed >> 16) as u8)
        .ok_or_else(|| {
            "Pixel-perfect GIF encoding found an RGBA color outside the supplied palette"
                .to_string()
        })
}

#[inline(always)]
pub(crate) fn exact_palette_index_packed_cached(
    mapper: &PaletteMapper<'_>,
    packed: u32,
    cache_keys: &mut [u32; 256],
    cache_values: &mut [u8; 256],
) -> Result<u8, String> {
    let rgb = packed & 0x00ff_ffff;
    let slot = (rgb as usize).wrapping_mul(2_654_435_761) & 255;
    if cache_keys[slot] == rgb {
        return Ok(cache_values[slot]);
    }
    let index = exact_palette_index_packed(mapper, packed)?;
    cache_keys[slot] = rgb;
    cache_values[slot] = index;
    Ok(index)
}

#[inline(always)]
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
pub(crate) unsafe fn mapped_quality_four_pixels_simd<
    const BITS: usize,
    const HAS_TRANSPARENT: bool,
>(
    rgba_pointer: *const u8,
    alpha_threshold: u8,
    transparent_index: u8,
    histogram_to_palette_pointer: *const u8,
) -> u32 {
    use core::arch::wasm32::{
        i32x4_bitmask, i32x4_extract_lane, u32x4_lt, u32x4_shl, u32x4_shr, u32x4_splat, v128_and,
        v128_bitselect, v128_load, v128_or,
    };

    let pixels = v128_load(rgba_pointer.cast());
    let transparent = if HAS_TRANSPARENT {
        u32x4_lt(
            u32x4_shr(pixels, 24),
            u32x4_splat(u32::from(alpha_threshold)),
        )
    } else {
        u32x4_splat(0)
    };
    if HAS_TRANSPARENT && i32x4_bitmask(transparent) == 0b1111 {
        return u32::from(transparent_index) * 0x0101_0101;
    }
    let indices = if BITS == 5 {
        v128_or(
            v128_or(
                v128_and(u32x4_shl(pixels, 7), u32x4_splat(0x7c00)),
                v128_and(u32x4_shr(pixels, 6), u32x4_splat(0x03e0)),
            ),
            v128_and(u32x4_shr(pixels, 19), u32x4_splat(0x001f)),
        )
    } else {
        v128_or(
            v128_or(
                v128_and(u32x4_shl(pixels, 4), u32x4_splat(0x0f00)),
                v128_and(u32x4_shr(pixels, 8), u32x4_splat(0x00f0)),
            ),
            v128_and(u32x4_shr(pixels, 20), u32x4_splat(0x000f)),
        )
    };
    let indices = if HAS_TRANSPARENT {
        v128_bitselect(u32x4_splat(1 << (BITS * 3)), indices, transparent)
    } else {
        indices
    };
    let code0 = *histogram_to_palette_pointer.add(i32x4_extract_lane::<0>(indices) as usize);
    let code1 = *histogram_to_palette_pointer.add(i32x4_extract_lane::<1>(indices) as usize);
    let code2 = *histogram_to_palette_pointer.add(i32x4_extract_lane::<2>(indices) as usize);
    let code3 = *histogram_to_palette_pointer.add(i32x4_extract_lane::<3>(indices) as usize);
    u32::from_le_bytes([code0, code1, code2, code3])
}

#[inline(always)]
unsafe fn write_quality_eight_pixels<const BITS: usize, const HAS_TRANSPARENT: bool>(
    rgba_pointer: *const u8,
    alpha_threshold: u8,
    _transparent_index: u8,
    histogram_to_palette_pointer: *const u8,
    output: *mut u8,
) {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        let low = mapped_quality_four_pixels_simd::<BITS, HAS_TRANSPARENT>(
            rgba_pointer,
            alpha_threshold,
            _transparent_index,
            histogram_to_palette_pointer,
        );
        let high = mapped_quality_four_pixels_simd::<BITS, HAS_TRANSPARENT>(
            rgba_pointer.add(16),
            alpha_threshold,
            _transparent_index,
            histogram_to_palette_pointer,
        );
        // Each SIMD group already produces four packed indices.
        std::ptr::write_unaligned(output.cast::<u32>(), low.to_le());
        std::ptr::write_unaligned(output.add(4).cast::<u32>(), high.to_le());
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        let mut codes = 0u64;
        for lane in 0..8 {
            let packed = u32::from_le(std::ptr::read_unaligned(rgba_pointer.add(lane * 4).cast()));
            let code = mapped_quality_pixel::<BITS, HAS_TRANSPARENT>(
                packed,
                alpha_threshold,
                _transparent_index,
                histogram_to_palette_pointer,
            );
            codes |= u64::from(code) << (lane * 8);
        }
        std::ptr::write_unaligned(output.cast::<u64>(), codes.to_le());
    }
}

#[inline(always)]
pub(crate) fn expand_four_literal_codes_to_nine_bits(packed_codes: u32) -> u64 {
    let paired =
        u64::from(packed_codes & 0x0000_ffff) | (u64::from(packed_codes & 0xffff_0000) << 2);
    (paired & 0x0000_0000_03fc_00ff) | ((paired & 0x0000_0003_fc00_ff00) << 1)
}

/// Map one frame through a quality plan. When a sample of the frame shows
/// that most groups of eight pixels with opaque content match the previous
/// frame, those groups copy the previous frame's indices instead. Equal RGBA
/// always maps to the same index, so the result matches a full mapping.
#[inline(never)]
pub(crate) fn map_quality_frame<const BITS: usize, const HAS_TRANSPARENT: bool>(
    rgba: &[u8],
    previous: Option<(&[u8], &[u8])>,
    alpha_threshold: u8,
    transparent_index: u8,
    histogram_to_palette: &[u8],
    out: &mut [u8],
) {
    const GROUP_BYTES: usize = 32;
    const SAMPLES: usize = 32;
    debug_assert_eq!(rgba.len(), out.len() * 4);
    let groups = out.len() / 8;
    // Fully transparent groups are already cheap to map, so only groups with
    // opaque pixels count toward reuse.
    let reuse = previous.filter(|(previous_rgba, _)| {
        let step = (groups / SAMPLES).max(1);
        let samples = groups.min(SAMPLES);
        let unchanged = (0..samples)
            .map(|sample| sample * step * GROUP_BYTES)
            .filter(|&offset| {
                (!HAS_TRANSPARENT
                    || (0..8).any(|pixel| rgba[offset + pixel * 4 + 3] >= alpha_threshold))
                    && rgba[offset..offset + GROUP_BYTES]
                        == previous_rgba[offset..offset + GROUP_BYTES]
            })
            .count();
        unchanged * 2 > samples
    });
    let Some((previous_rgba, previous_indices)) = reuse else {
        map_quality_pixels_grouped::<BITS, HAS_TRANSPARENT>(
            rgba,
            alpha_threshold,
            transparent_index,
            histogram_to_palette,
            out,
        );
        return;
    };
    let rgba_pointer = rgba.as_ptr();
    let previous_pointer = previous_rgba.as_ptr();
    let table = histogram_to_palette.as_ptr();
    let out_pointer = out.as_mut_ptr();
    for group in 0..groups {
        let (offset, pixel) = (group * GROUP_BYTES, group * 8);
        let unchanged = unsafe {
            rgba_blocks_equal_16(rgba_pointer.add(offset), previous_pointer.add(offset))
                && rgba_blocks_equal_16(
                    rgba_pointer.add(offset + 16),
                    previous_pointer.add(offset + 16),
                )
        };
        if unchanged {
            out[pixel..pixel + 8].copy_from_slice(&previous_indices[pixel..pixel + 8]);
            continue;
        }
        unsafe {
            write_quality_eight_pixels::<BITS, HAS_TRANSPARENT>(
                rgba_pointer.add(offset),
                alpha_threshold,
                transparent_index,
                table,
                out_pointer.add(pixel),
            );
        }
    }
    for (pixel, slot) in out.iter_mut().enumerate().skip(groups * 8) {
        let packed =
            u32::from_le(unsafe { std::ptr::read_unaligned(rgba_pointer.add(pixel * 4).cast()) });
        *slot = mapped_quality_pixel::<BITS, HAS_TRANSPARENT>(
            packed,
            alpha_threshold,
            transparent_index,
            table,
        );
    }
}

/// Map RGBA pixels to palette indices eight at a time through a quality
/// plan's coarse-cell table. When the plan has a transparent index, the
/// table's final entry holds it; otherwise the table has one entry per cell.
pub(crate) fn map_quality_pixels_grouped<const BITS: usize, const HAS_TRANSPARENT: bool>(
    rgba_stream: &[u8],
    alpha_threshold: u8,
    transparent_index: u8,
    histogram_to_palette: &[u8],
    indexed: &mut [u8],
) {
    debug_assert_eq!(rgba_stream.len(), indexed.len() * 4);
    debug_assert!(
        indexed.is_empty()
            || histogram_to_palette.len() >= (1 << (BITS * 3)) + usize::from(HAS_TRANSPARENT)
    );
    let rgba_pointer = rgba_stream.as_ptr();
    let table = histogram_to_palette.as_ptr();
    let indexed_pointer = indexed.as_mut_ptr();
    let pixel_count = indexed.len();
    let mut pixel = 0usize;
    while pixel + 8 <= pixel_count {
        unsafe {
            write_quality_eight_pixels::<BITS, HAS_TRANSPARENT>(
                rgba_pointer.add(pixel * 4),
                alpha_threshold,
                transparent_index,
                table,
                indexed_pointer.add(pixel),
            );
        }
        pixel += 8;
    }
    while pixel < pixel_count {
        let packed =
            u32::from_le(unsafe { std::ptr::read_unaligned(rgba_pointer.add(pixel * 4).cast()) });
        indexed[pixel] = mapped_quality_pixel::<BITS, HAS_TRANSPARENT>(
            packed,
            alpha_threshold,
            transparent_index,
            table,
        );
        pixel += 1;
    }
}

#[inline(always)]
pub(crate) fn mapped_quality_pixel<const BITS: usize, const HAS_TRANSPARENT: bool>(
    packed: u32,
    alpha_threshold: u8,
    transparent_index: u8,
    histogram_to_palette: *const u8,
) -> u8 {
    if HAS_TRANSPARENT && ((packed >> 24) as u8) < alpha_threshold {
        transparent_index
    } else {
        let index = quality_histogram_index_packed::<BITS>(packed);
        unsafe { *histogram_to_palette.add(index) }
    }
}

/// Difference in squared distance between a candidate and the seed, minimized
/// over one channel of the cell. The difference is linear in the query, so a
/// minimum is attained at one of the two endpoints.
#[inline(always)]
fn axis_margin(center2: i32, span: i32, candidate: i32, seed: i32) -> i32 {
    let delta = candidate - seed;
    delta * (candidate + seed - center2) - span * delta.abs()
}

#[inline(always)]
fn axis_gap(lo: i32, span: i32, min: u8, max: u8) -> i32 {
    (lo - i32::from(max)).max(i32::from(min) - lo - span).max(0)
}

/// Cache only colors that can be closer than the cell's initial choice. A
/// rejected color cannot improve any pixel in this cell, even on its edges.
#[inline(never)]
fn collect_cell_candidates(
    packed: u32,
    span: i32,
    seed: u8,
    palette: &[u32],
    tree: &PaletteKdTree,
    out: &mut Vec<u32>,
) {
    let seed_color = palette[usize::from(seed)];
    let sr = (seed_color >> 16) as i32;
    let sg = ((seed_color >> 8) & 255) as i32;
    let sb = (seed_color & 255) as i32;
    let r = i32::from(packed as u8) & !span;
    let g = i32::from((packed >> 8) as u8) & !span;
    let b = i32::from((packed >> 16) as u8) & !span;
    let far = |lo: i32, v: i32| (v - lo).max(lo + span - v);
    let bound = far(r, sr).pow(2) + far(g, sg).pow(2) + far(b, sb).pow(2);
    out.push((seed_color << 8) | u32::from(seed));
    let mut pos = 0;
    while pos < tree.nodes.len() {
        let node = &tree.nodes[pos];
        let dr = axis_gap(r, span, node.min_red, node.max_red);
        let dg = axis_gap(g, span, node.min_green, node.max_green);
        let db = axis_gap(b, span, node.min_blue, node.max_blue);
        if dr * dr + dg * dg + db * db > bound {
            pos = usize::from(node.escape);
            continue;
        }
        let margin = axis_margin(2 * r + span, span, i32::from(node.red), sr)
            + axis_margin(2 * g + span, span, i32::from(node.green), sg)
            + axis_margin(2 * b + span, span, i32::from(node.blue), sb);
        if margin < 0 || (margin == 0 && node.palette_index < seed) {
            out.push(
                (palette[usize::from(node.palette_index)] << 8) | u32::from(node.palette_index),
            );
        }
        pos += 1;
    }
}

/// A complete RGB grid has an independent nearest entry on each axis.
/// Verify the palette itself because a grid histogram can contain off-grid
/// colors and the planner can pad unused entries with the last color.
fn grid_channel_tables(mut palette: &[u32]) -> Option<[[u8; 256]; 3]> {
    while palette.len() > 1 && palette.last() == palette.get(palette.len() - 2) {
        palette = &palette[..palette.len() - 1];
    }
    let prefix = |shift: u32| {
        palette
            .iter()
            .take_while(|&&c| c >> shift == palette[0] >> shift)
            .count()
    };
    let row = prefix(8);
    let plane = prefix(16);
    if !plane.is_multiple_of(row) || !palette.len().is_multiple_of(plane) {
        return None;
    }
    for (i, &color) in palette.iter().enumerate() {
        let red = palette[i / plane * plane] & 0xff0000;
        let green = palette[i % plane / row * row] & 0xff00;
        let blue = palette[i % row] & 255;
        if color != red | green | blue {
            return None;
        }
    }
    let mut tables = [[0u8; 256]; 3];
    for (table, (shift, stride, limit)) in
        tables
            .iter_mut()
            .zip([(16, plane, palette.len()), (8, row, plane), (0, 1, row)])
    {
        let channel = |i: usize| ((palette[i] >> shift) & 255) as usize;
        let mut start = 0;
        for i in (stride..limit).step_by(stride) {
            let previous = channel(i - stride);
            let next = channel(i);
            if next <= previous {
                return None;
            }
            // A midpoint tie belongs to the lower palette index.
            let end = (previous + next) / 2 + 1;
            table[start..end].fill((i - stride) as u8);
            start = end;
        }
        table[start..].fill((limit - stride) as u8);
    }
    Some(tables)
}

#[inline(never)]
pub(crate) fn map_nearest_colors(
    rgba: &[u8],
    threshold: u8,
    transparent: u8,
    bits: usize,
    seeds: &[u8],
    palette: &[u32],
    indexed: &mut [u8],
) {
    if palette.len() < 2 {
        for (out, pixel) in indexed.iter_mut().zip(rgba.chunks_exact(4)) {
            *out = if pixel[3] < threshold { transparent } else { 0 };
        }
        return;
    }
    if let Some([red, green, blue]) = grid_channel_tables(palette) {
        for (out, p) in indexed.iter_mut().zip(rgba.chunks_exact(4)) {
            *out = if p[3] < threshold {
                transparent
            } else {
                red[usize::from(p[0])] + green[usize::from(p[1])] + blue[usize::from(p[2])]
            };
        }
        return;
    }
    let tree = PaletteKdTree::new(palette);
    let mut ranges = vec![(0u32, 0u32); 1 << (bits * 3)];
    let mut colors = Vec::with_capacity(4096);
    let span = (1 << (8 - bits)) - 1;
    // Store the index in the high byte. Skip cache hits on the empty marker,
    // which can also represent white at palette index 255.
    let mut cache = vec![u32::MAX; 8192];
    for (out, pixel) in indexed.iter_mut().zip(rgba.chunks_exact(4)) {
        let [r, g, b, a] = <[u8; 4]>::try_from(pixel).unwrap();
        if a < threshold {
            *out = transparent;
            continue;
        }
        let rgb = u32::from_le_bytes([r, g, b, 0]);
        let slot = &mut cache[(rgb.wrapping_mul(2_654_435_761) >> 19) as usize];
        if *slot & 0x00ff_ffff == rgb && *slot != u32::MAX {
            *out = (*slot >> 24) as u8;
            continue;
        }
        let cell = if bits == 4 {
            quality_histogram_index_packed::<4>(rgb)
        } else {
            quality_histogram_index_packed::<5>(rgb)
        };
        let range = &mut ranges[cell];
        if range.1 == 0 {
            range.0 = colors.len() as u32;
            collect_cell_candidates(rgb, span, seeds[cell], palette, &tree, &mut colors);
            range.1 = colors.len() as u32;
        }
        let candidates = &colors[range.0 as usize..range.1 as usize];
        let index = if candidates.len() == 1 {
            candidates[0] as u8
        } else {
            let mut best = u32::MAX;
            for &candidate in candidates {
                let d = palette_color_distance(candidate >> 8, r, g, b);
                best = best.min((d << 8) | (candidate & 255));
            }
            best as u8
        };
        *slot = rgb | (u32::from(index) << 24);
        *out = index;
    }
}

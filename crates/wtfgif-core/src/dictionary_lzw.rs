//! Full-dictionary LZW for the smallest output mode.
//!
//! A direct slot uses 16 address bits. The low four address bits and
//! the four tag bits identify the full pixel index. Each layout gives
//! every prefix a different slot for a fixed index. If a different
//! pair already uses the slot, search the hash table.
//! Each entry holds the 12-bit extension code in its low bits.

const DIRECT_SLOTS: usize = 4096 * 16;
pub(crate) const DICTIONARY_SLOTS: usize = DIRECT_SLOTS + 1 + (1 << 13);
const LAST_CODE: u32 = 4095;

/// Keep related indices together on short images and long runs.
/// With five or more changes in 16 pairs, spreading the entries
/// usually reduces collisions. The sample only selects the layout.
#[inline(always)]
fn spread_dictionary_slots(pixels: &[u8]) -> bool {
    if pixels.len() < 4096 {
        return false;
    }
    let at = pixels.len() / 2;
    let sample = &pixels[at..at + 17];
    const MAX_EQUAL_PAIRS: u32 = 11;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::{i8x16_bitmask, i8x16_eq, v128_load};
        // SAFETY: Both 16-byte loads fit in the 17-byte sample.
        let eq = unsafe {
            i8x16_eq(
                v128_load(sample.as_ptr().cast()),
                v128_load(sample.as_ptr().add(1).cast()),
            )
        };
        i8x16_bitmask(eq).count_ones() <= MAX_EQUAL_PAIRS
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        sample.windows(2).filter(|p| p[0] == p[1]).count() <= MAX_EQUAL_PAIRS as usize
    }
}

/// Multiplication by 257 places a copy of the index in each byte.
/// XOR preserves the low four bits of the index. Given the index,
/// the same XOR recovers the prefix.
#[inline(always)]
fn direct_slot<const SPREAD: bool>(prefix: u32, index: u32) -> usize {
    if SPREAD {
        ((prefix << 4) ^ (index * 257)) as usize
    } else {
        ((prefix << 4) | (index & 15)) as usize
    }
}

/// The word after the direct slots stores the generation for the next call.
/// Clear all slots before a generation number can repeat.
#[inline(always)]
fn next_generation(direct: &mut [u32]) -> u32 {
    let mut generation = direct[DIRECT_SLOTS].wrapping_add(1 << 16);
    if generation == 0 {
        direct.fill(0);
        generation = 1 << 16;
    }
    direct[DIRECT_SLOTS] = generation;
    generation
}

/// An image can use only the first part of the palette. Stop as soon
/// as an index requires the full width. Otherwise combine all used bits.
#[inline(always)]
fn image_code_size(pixels: &[u8], palette_bits: u8) -> u8 {
    if palette_bits == 2 || u32::from(pixels[0]) * 2 >= 1 << palette_bits {
        return palette_bits;
    }
    let (groups, tail) = pixels.as_chunks::<8>();
    let high_bits = 0x0101_0101_0101_0101u64 << (palette_bits - 1);
    let mut used = 0u64;
    for group in groups {
        used |= u64::from_le_bytes(*group);
        if used & high_bits != 0 {
            return palette_bits;
        }
    }
    used |= used >> 32;
    used |= used >> 16;
    used |= used >> 8;
    for &pixel in tail {
        used |= u64::from(pixel);
    }
    (8 - (used as u8).leading_zeros() as u8).max(2)
}

/// Append one image-data block coded with full-dictionary LZW: the minimum
/// code size, sub-blocks, and the block terminator. `table` holds at least
/// `DICTIONARY_SLOTS` entries of scratch. When a literal stream is also
/// available, a full dictionary can prove this image has already lost.
/// Return false in that case and leave the output unchanged.
#[inline(always)]
pub(crate) fn write_dictionary_lzw_image(
    output: &mut Vec<u8>,
    pixels: &[u8],
    palette_bits: u8,
    table: &mut [u32],
    compare_literal: bool,
) -> bool {
    debug_assert!((2..=8).contains(&palette_bits));
    debug_assert!(table.len() >= DICTIONARY_SLOTS);
    debug_assert!(!pixels.is_empty());
    let minimum_code_size = image_code_size(pixels, palette_bits);
    // The 16 slots per prefix cover all four-bit indices without a
    // collision. Compile a loop that can omit the hash table entirely.
    if minimum_code_size <= 4 {
        write_lzw::<true, false>(
            output,
            pixels,
            palette_bits,
            minimum_code_size,
            table,
            compare_literal,
        )
    } else if spread_dictionary_slots(pixels) {
        write_lzw::<false, true>(
            output,
            pixels,
            palette_bits,
            minimum_code_size,
            table,
            compare_literal,
        )
    } else {
        write_lzw::<false, false>(
            output,
            pixels,
            palette_bits,
            minimum_code_size,
            table,
            compare_literal,
        )
    }
}

/// When each index fits a direct slot, the dictionary never needs a hash lookup.
#[inline(never)]
fn write_lzw<const SMALL: bool, const SPREAD: bool>(
    output: &mut Vec<u8>,
    pixels: &[u8],
    palette_bits: u8,
    minimum_code_size: u8,
    table: &mut [u32],
    compare_literal: bool,
) -> bool {
    let clear = 1u32 << minimum_code_size;
    // Keep the number of phrases per dictionary constant. A narrower
    // starting width must leave all reset positions unchanged.
    let last_code = LAST_CODE - (1u32 << palette_bits) + clear;
    let first_entry = clear + 2;
    // A frame can add at most one entry per pixel, so small frames use a
    // smaller table and clear less memory.
    let entries = pixels.len().min((LAST_CODE + 1 - first_entry) as usize);
    let slot_bits = (entries * 2)
        .next_power_of_two()
        .trailing_zeros()
        .clamp(8, 13);
    let (direct, table) = table.split_at_mut(DIRECT_SLOTS + 1);
    let mut generation = next_generation(direct);
    let table = &mut table[..1 << slot_bits];
    let slot_mask = table.len() - 1;

    if !SMALL && compare_literal && minimum_code_size == 8 && looks_like_noise(pixels) {
        let budget = super::literal_lzw_block_size(pixels.len(), 8)
            .ok()
            .and_then(|bytes| bytes.checked_mul(8));
        if budget.is_some_and(|bits| exceeds_pair_budget(pixels, bits, table)) {
            return false;
        }
    }
    output.push(minimum_code_size);
    // Leave one byte for the length of the first block.
    let start = output.len() + 1;
    // Every code covers at least one pixel and is at most 12 bits wide; add
    // one clear per full dictionary, the first clear, and the end code.
    let max_codes = pixels.len() + pixels.len() / (last_code + 1 - first_entry) as usize + 3;
    let max_bytes = packed_code_bytes(max_codes, 12);
    output.reserve(max_bytes + max_bytes.div_ceil(255) + 1 + 8);
    let base = output.as_mut_ptr();
    let mut position = start;
    let mut bits = 0u64;
    let mut bit_count = 0u32;
    let mut width = u32::from(minimum_code_size) + 1;
    // Store all pending bits and advance past each complete byte. The
    // reservation above leaves eight writable bytes past every position.
    let mut emit = |code: u32, width: u32| {
        bits |= u64::from(code) << bit_count;
        bit_count += width;
        unsafe { std::ptr::write_unaligned(base.add(position).cast::<u64>(), bits.to_le()) };
        let bytes = bit_count >> 3;
        position += bytes as usize;
        bits >>= bytes * 8;
        bit_count &= 7;
        position
    };

    if !SMALL {
        table.fill(0);
    }
    emit(clear, width);
    let mut next = first_entry;
    let mut prefix = u32::from(pixels[0]);
    let mut skip = 0;
    // The first phrase is one pixel. Each subsequent phrase in a solid
    // run is the code we just inserted, with one extra pixel. Stop before
    // a partial match or a clear, then use the normal dictionary.
    if pixels.len() >= 64 && pixels[..8] == [pixels[0]; 8] {
        let pixel = u32::from(pixels[0]);
        let length = super::compact::run_end(pixels, 0, pixels[0]);
        let tag = generation | ((pixel & 0xf0) << 8);
        let mut run = 1;
        while skip + run < length && next <= last_code {
            emit(prefix, width);
            let address = direct_slot::<SPREAD>(prefix, pixel);
            direct[address] = tag | next;
            prefix = next;
            width = u32::BITS - next.leading_zeros();
            next += 1;
            skip += run;
            run += 1;
        }
        prefix = pixel;
    }
    'pixels: for &pixel in &pixels[skip + 1..] {
        if SMALL {
            let slot = direct_slot::<false>(prefix, u32::from(pixel));
            let entry = direct[slot];
            // Only this generation can have a value this large.
            if entry >= generation {
                prefix = entry & LAST_CODE;
                continue 'pixels;
            }
            direct[slot] = generation | next;
        } else {
            let key = (prefix << 8) | u32::from(pixel);
            let address = direct_slot::<SPREAD>(prefix, u32::from(pixel));
            let last = direct[address];
            let tag = generation | ((u32::from(pixel) & 0xf0) << 8);
            // Only the low 12 code bits can differ on a hit.
            if (last ^ tag) <= LAST_CODE {
                prefix = last & LAST_CODE;
                continue 'pixels;
            }
            // The next clear discards the last insertion if the table is full.
            if last < generation {
                direct[address] = tag | next;
            } else {
                let mut slot = (key.wrapping_mul(0x9E37_79B1) >> (32 - slot_bits)) as usize;
                loop {
                    let entry = table[slot];
                    if entry == 0 {
                        table[slot] = (key << 12) | next;
                        break;
                    }
                    if entry >> 12 == key {
                        prefix = entry & 0xfff;
                        continue 'pixels;
                    }
                    slot = (slot + 1) & slot_mask;
                }
            }
        }
        emit(prefix, width);
        if next <= last_code {
            // The decoder adds this entry one code later. The new width
            // is the bit length of the code just inserted. Counting bits
            // directly was faster in the encoder-only Wasm build.
            next += 1;
            if cfg!(feature = "encode-only") {
                width = u32::BITS - (next - 1).leading_zeros();
            } else {
                width += u32::from(next > (1 << width));
            }
        } else {
            let raw = emit(clear, width) - start;
            // Check only at a dictionary reset. Complete bytes cannot be
            // retracted, and the same framing applies to both streams.
            if compare_literal && exceeds_literal(raw, pixels.len(), palette_bits) {
                output.pop();
                return false;
            }
            if !SMALL {
                table.fill(0);
            }
            generation = next_generation(direct);
            next = first_entry;
            width = u32::from(minimum_code_size) + 1;
        }
        prefix = u32::from(pixel);
    }
    emit(prefix, width);
    emit(clear + 1, width);
    // At a width change the end code has one extra high bit. It is zero.
    // The wide store in emit already wrote that bit. If the old width
    // ended on a byte boundary, include one more byte in the block.
    if bit_count != 0 || (width < 12 && next == 1 << width) {
        position += 1;
    }
    // SAFETY: The writer filled the raw stream within the reserved space.
    unsafe { frame_sub_blocks(output, start, position - start) };
    true
}

#[inline(never)]
fn exceeds_literal(raw: usize, pixel_count: usize, minimum_code_size: u8) -> bool {
    let limit = super::literal_lzw_block_size(pixel_count, minimum_code_size).unwrap_or(usize::MAX);
    raw + raw.div_ceil(255) + 2 > limit
}

/// Eight codes occupy exactly `width` bytes. Count complete groups first.
/// The bit count for a large image can overflow a 32-bit Wasm register
/// even when the byte count fits.
#[inline(always)]
pub(crate) fn packed_code_bytes(codes: usize, width: usize) -> usize {
    (codes / 8) * width + ((codes % 8) * width).div_ceil(8)
}

/// Insert block lengths and the terminator. Keep the first block in place.
///
/// # Safety
/// The caller must initialize the raw stream at `start`, leave one free byte
/// before it and reserve space for all block lengths and the terminator.
pub(crate) unsafe fn frame_sub_blocks(output: &mut Vec<u8>, start: usize, raw_length: usize) {
    let block_count = raw_length.div_ceil(255);
    let final_length = start + raw_length + block_count;
    debug_assert!(start > 0 && raw_length > 0 && final_length <= output.capacity());
    // SAFETY: Each move reads initialized bytes before another move can
    // overwrite them. The ranges can overlap. Include only completed blocks.
    unsafe {
        let raw = output.as_mut_ptr().add(start);
        for block in (1..block_count).rev() {
            let offset = block * 255;
            let length = (raw_length - offset).min(255);
            let destination = raw.add(block * 256);
            std::ptr::copy(raw.add(offset), destination, length);
            destination.sub(1).write(length as u8);
        }
        raw.sub(1).write(raw_length.min(255) as u8);
        raw.add(raw_length + block_count - 1).write(0);
        output.set_len(final_length);
    }
}

/// Spend time on the proof only for large images with varied local changes.
/// Sample eight strips. These thresholds cannot select an output stream.
#[inline(never)]
fn looks_like_noise(pixels: &[u8]) -> bool {
    if pixels.len() < 4096 {
        return false;
    }
    let step = pixels.len() / 9;
    for i in 1..=8 {
        let mut changes = 0u64;
        for pair in pixels[i * step..i * step + 80].windows(2) {
            changes |= 1u64 << (pair[1].wrapping_sub(pair[0]) & 63);
        }
        if changes.count_ones() < 34 {
            return false;
        }
    }
    true
}

/// Return true only if the dictionary stream with eight-bit indices must
/// exceed the literal block. The budget includes the framing and padding.
#[inline(never)]
fn exceeds_pair_budget(mut pixels: &[u8], mut bits: usize, table: &mut [u32]) -> bool {
    // A full dictionary emits 3839 phrases plus a clear or end code.
    const PHRASES: usize = 4095 - 256;
    const FULL_BITS: usize = 255 * 9 + 512 * 10 + 1024 * 11 + 2049 * 12;
    // Reuse the hash table before its first clear. The direct slots are live.
    debug_assert_eq!(table.len(), 1 << 13);
    let seen = &mut table[..2048];
    loop {
        // A partial dictionary spends at least nine bits per phrase.
        let limit = if bits >= FULL_BITS {
            PHRASES
        } else {
            (bits / 9).min(PHRASES)
        };
        if limit >= pixels.len() {
            return false;
        }
        if limit == 0 {
            return true;
        }
        seen.fill(0);
        // A pair first occurs across a phrase boundary. Each later use
        // inside a phrase requires that earlier occurrence. Thus N phrases
        // cover at most N-1 distinct pairs since the last clear. The longest
        // possible prefix leaves the shortest suffix for the next group.
        let mut room = limit;
        let mut cut = 0;
        for (i, pair) in pixels.windows(2).take(4096).enumerate() {
            let key = usize::from(u16::from_le_bytes([pair[0], pair[1]]));
            let bit = 1u32 << (key & 31);
            let slot = &mut seen[key >> 5];
            room -= usize::from(*slot & bit == 0);
            *slot |= bit;
            if room == 0 {
                cut = i + 1;
                break;
            }
            // If 17 or more of the first 513 pairs repeat, stop the test.
            // Either scan limit sends the image to the complete encoder.
            if i == 512 && limit - room < 497 {
                return false;
            }
        }
        if cut == 0 {
            return false;
        }
        if bits < FULL_BITS {
            return true;
        }
        bits -= FULL_BITS;
        pixels = &pixels[cut..];
    }
}

#[cfg(test)]
mod edge_tests {
    use super::*;

    fn image(pixels: &[u8], depth: u8, slots: &mut [u32]) -> Vec<u8> {
        let mut output = Vec::new();
        assert!(write_dictionary_lzw_image(
            &mut output,
            pixels,
            depth,
            slots,
            false
        ));
        output
    }

    #[test]
    fn image_blocks_keep_every_byte_and_the_prefix() {
        let raw: Vec<u8> = (0..=65536).map(|i| (i * 17) as u8).collect();
        for length in [
            1, 254, 255, 256, 509, 510, 511, 764, 765, 766, 65025, 65536, 65537,
        ] {
            let input = &raw[..length];
            let mut expected = vec![12, 34, 56];
            for block in input.chunks(255) {
                expected.push(block.len() as u8);
                expected.extend_from_slice(block);
            }
            expected.push(0);

            let mut output = Vec::with_capacity(expected.len());
            output.extend_from_slice(&expected[..3]);
            let start = output.len() + 1;
            // SAFETY: Copy only the raw bytes. Leave all length bytes and
            // the terminator for the writer. The capacity fits the result.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    input.as_ptr(),
                    output.as_mut_ptr().add(start),
                    length,
                );
                frame_sub_blocks(&mut output, start, length);
            }
            assert_eq!(output, expected, "raw length {length}");
        }
    }

    #[test]
    fn packed_lengths_cross_the_32_bit_limit() {
        for width in 3..=12 {
            let boundary = u32::MAX as usize / width;
            for codes in boundary - 8..=boundary + 8 {
                let expected = (codes as u64 * width as u64).div_ceil(8);
                assert_eq!(packed_code_bytes(codes, width) as u64, expected);
            }
        }
    }

    #[test]
    fn end_code_at_an_eight_bit_boundary_needs_nine_bits() {
        let pixels: Vec<u8> = (0..127).collect();
        let block = image(&pixels, 7, &mut vec![0; DICTIONARY_SLOTS]);
        // One clear code and 127 pixels use 128 bytes.
        // The end code then needs nine bits, or two more bytes.
        assert_eq!(&block[..3], &[7, 130, 128]);
        assert_eq!(&block[3..130], pixels.as_slice());
        assert_eq!(&block[130..], &[129, 0, 0]);
    }

    #[test]
    fn narrow_end_code_can_cross_a_byte_boundary() {
        // Each adjacent pair is unique. The decoder reads three data
        // codes at three bits, then eight at four bits. Including the
        // clear and the five-bit end code, the stream needs 49 bits.
        let pixels = [0, 0, 1, 0, 2, 0, 3, 1, 1, 2, 1];
        let block = image(&pixels, 8, &mut vec![0; DICTIONARY_SLOTS]);
        assert_eq!(&block[..2], &[2, 7]);
        assert_eq!(&block[8..], &[0, 0]);
    }

    #[test]
    fn code_width_depends_on_the_highest_index_in_each_rectangle() {
        for depth in 2..=8 {
            for bit in 1..=depth {
                for at in [0, 7, 8, 15, 16, 20] {
                    let mut pixels = [0; 21];
                    pixels[at] = 1 << (bit - 1);
                    assert_eq!(image_code_size(&pixels, depth), bit.max(2));
                }
            }
        }
    }

    #[test]
    fn high_indices_in_the_tail_keep_their_bits() {
        let mut pixels = [0; 15];
        for (last, bits) in [(0, 2), (3, 2), (4, 3), (64, 7), (128, 8), (255, 8)] {
            pixels[14] = last;
            assert_eq!(image_code_size(&pixels, 8), bits);
        }
    }

    #[test]
    fn pair_bound_preserves_the_winner_and_the_output_prefix() {
        let mut state = 0x87ab_cdef_u32;
        let pixels: Vec<_> = (0..65536)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                (state >> 24) as u8
            })
            .collect();
        let mut slots = vec![0; DICTIONARY_SLOTS];
        let mut reference = vec![0; DICTIONARY_SLOTS];
        for size in [4095, 4096, 4097, 8191, 16384, 65536] {
            let input = &pixels[..size];
            let full = image(input, 8, &mut reference);
            let literal = super::super::literal_lzw_block_size(size, 8).unwrap();
            if size == 65536 {
                assert!(looks_like_noise(input));
                let hash_table = &mut slots[DIRECT_SLOTS + 1..];
                assert!(exceeds_pair_budget(input, literal * 8, hash_table));
            }
            let mut output = vec![1, 2, 3];
            if write_dictionary_lzw_image(&mut output, input, 8, &mut slots, true) {
                assert_eq!(&output[3..], full);
            } else {
                assert_eq!(output, [1, 2, 3]);
                assert!(full.len() > literal);
            }
        }

        // The samples look noisy, but the repeated tile compresses well.
        let tile = pixels[..1024].repeat(64);
        let mut output = Vec::new();
        assert!(looks_like_noise(&tile));
        assert!(write_dictionary_lzw_image(
            &mut output,
            &tile,
            8,
            &mut slots,
            true
        ));
        assert_eq!(output, image(&tile, 8, &mut reference));
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn full_dictionary_clears_the_last_pair_before_generation_wrap() {
        // Alternating the low and high halves of the palette gives 3,839
        // distinct pairs. With adjacent slots the last pair fills a hash
        // slot for prefix 14 and a direct slot for prefix 16. The two
        // layouts must give the same output across a generation wrap.
        for prefix in [14, 16] {
            let mut pixels: Vec<u8> = (0..1920)
                .flat_map(|i| [(i / 128) as u8, (128 + i % 128) as u8])
                .collect();
            pixels[3838] = prefix;
            pixels.extend_from_within(..1024);

            let mut slots = vec![0; DICTIONARY_SLOTS];
            slots[DIRECT_SLOTS] = 0xfffe_0000;
            let mut block = Vec::new();
            assert!(write_lzw::<false, false>(
                &mut block, &pixels, 8, 8, &mut slots, false
            ));
            assert_eq!(slots[DIRECT_SLOTS], 1 << 16);
            slots[DIRECT_SLOTS] = 0xfffe_0000;
            assert!(spread_dictionary_slots(&pixels));
            assert_eq!(image(&pixels, 8, &mut slots), block);
            assert_eq!(slots[DIRECT_SLOTS], 1 << 16);
            let raw: Vec<u8> = block[1..block.len() - 1]
                .chunks(256)
                .flat_map(|chunk| &chunk[1..])
                .copied()
                .collect();
            let mut output = vec![0; pixels.len()];
            crate::lzw_decode_to_indices_copy_with_scratch(
                8,
                &raw,
                &mut output,
                &mut Default::default(),
            )
            .unwrap();
            assert_eq!(output, pixels);
        }
    }

    #[test]
    fn spread_depends_on_image_size_and_changes_in_the_sample() {
        let mut input = vec![0; 4096];
        let start = input.len() / 2;
        for i in 0..=16 {
            input[start + i] = i.min(4) as u8;
        }
        assert!(!spread_dictionary_slots(&input));
        input[start + 16] = 5;
        assert!(spread_dictionary_slots(&input));
        input.truncate(4095);
        assert!(!spread_dictionary_slots(&input));
    }

    #[test]
    fn address_and_tag_identify_every_pair() {
        for prefix in 0..=LAST_CODE {
            for index in 0..=255 {
                let adjacent = direct_slot::<false>(prefix, index) as u32;
                assert_eq!(adjacent >> 4, prefix);
                assert_eq!(adjacent & 15, index & 15);
                let slot = direct_slot::<true>(prefix, index) as u32;
                let recovered = (index & 0xf0) | (slot & 15);
                assert!(slot < DIRECT_SLOTS as u32);
                assert_eq!(recovered, index);
                assert_eq!((slot ^ (recovered * 257)) >> 4, prefix);
            }
        }
    }

    #[test]
    fn direct_slots_survive_resets_and_generation_wrap() {
        let mut seed = 99u32;
        let mut reused = vec![0; DICTIONARY_SLOTS];
        for depth in [8, 2, 4, 3, 7, 4] {
            let pixels: Vec<u8> = (0..100_000)
                .map(|_| {
                    seed ^= seed << 13;
                    seed ^= seed >> 17;
                    seed ^= seed << 5;
                    (seed & ((1 << depth) - 1)) as u8
                })
                .collect();
            reused[DIRECT_SLOTS] = 0xfffe_0000;
            let expected = image(&pixels, depth, &mut vec![0; DICTIONARY_SLOTS]);
            assert_eq!(image(&pixels, depth, &mut reused), expected);
        }
    }

    #[test]
    fn collision_and_epoch_wrap_keep_the_same_stream() {
        let mut slots = vec![0u32; DICTIONARY_SLOTS];
        let values: Vec<u8> = (0..131073)
            .map(|i: usize| ((i.wrapping_mul(109).wrapping_add(i >> 7) & 15) as u8) << 4)
            .collect();
        let reference = image(&values, 8, &mut slots);
        // Set all direct slots to a stale value and force the next epoch to wrap.
        slots[..DIRECT_SLOTS].fill((1 << 16) | 514);
        slots[DIRECT_SLOTS] = 0xffff0000;
        assert_eq!(reference, image(&values, 8, &mut slots));
    }
}

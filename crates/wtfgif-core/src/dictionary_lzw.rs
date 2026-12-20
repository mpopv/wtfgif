//! Full-dictionary LZW for the smallest output mode.
//!
//! Each prefix has 16 direct slots. The low four bits of the pixel index
//! select a slot. The tag holds the other four bits and a generation number.
//! A different index in the same slot uses the original hash table.
//! Each entry holds the 12-bit extension code in its low bits.

const DIRECT_SLOTS: usize = 4096 * 16;
pub(crate) const DICTIONARY_SLOTS: usize = DIRECT_SLOTS + 1 + (1 << 13);
const LAST_CODE: u32 = 4095;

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

/// An image can use only the first part of a large global palette.
/// The OR of all pixel indices gives the highest bit in use.
#[inline(always)]
fn image_code_size(pixels: &[u8], palette_bits: u8) -> u8 {
    if palette_bits < 7 {
        return palette_bits;
    }
    let (groups, tail) = pixels.as_chunks::<8>();
    let mut used = 0u64;
    for group in groups {
        used |= u64::from_le_bytes(*group);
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

    output.push(minimum_code_size);
    let start = output.len();
    // Every code covers at least one pixel and is at most 12 bits wide; add
    // one clear per full dictionary, the first clear, and the end code.
    let max_codes = pixels.len() + pixels.len() / (last_code + 1 - first_entry) as usize + 3;
    let max_bytes = (max_codes * 12).div_ceil(8);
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

    table.fill(0);
    emit(clear, width);
    let mut next = first_entry;
    let mut prefix = u32::from(pixels[0]);
    'pixels: for &pixel in &pixels[1..] {
        let key = (prefix << 8) | u32::from(pixel);
        let address = ((prefix << 4) | (u32::from(pixel) & 0x0f)) as usize;
        let last = direct[address];
        let tag = generation | ((u32::from(pixel) & 0xf0) << 8);
        if last & !LAST_CODE == tag {
            prefix = last & LAST_CODE;
            continue 'pixels;
        }
        let mut slot = (key.wrapping_mul(0x9E37_79B1) >> (32 - slot_bits)) as usize;
        // A slot from an older generation is empty. Only a collision
        // in this generation can have an entry in the hash table.
        let new_direct = last < generation;
        if !new_direct {
            loop {
                // SAFETY: `slot` is masked to the table length.
                let entry = unsafe { *table.get_unchecked(slot) };
                if entry == 0 {
                    break;
                }
                if entry >> 12 == key {
                    prefix = entry & 0xfff;
                    continue 'pixels;
                }
                slot = (slot + 1) & slot_mask;
            }
        }
        emit(prefix, width);
        if next <= last_code {
            // Codes start above the clear code, so a stored entry is never 0.
            if new_direct {
                direct[address] = tag | next;
            } else {
                table[slot] = (key << 12) | next;
            }
            next += 1;
            // The decoder adds each entry one code later than the writer, so
            // it widens its codes when `next` passes the width's last code.
            width += u32::from(next > (1 << width));
        } else {
            let raw = emit(clear, width) - start;
            // Check only at a dictionary reset. Complete bytes cannot be
            // retracted, and the same framing applies to both streams.
            if compare_literal && exceeds_literal(raw, pixels.len(), palette_bits) {
                output.pop();
                return false;
            }
            table.fill(0);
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
    frame_sub_blocks(output, start, position - start);
    true
}

#[inline(never)]
fn exceeds_literal(raw: usize, pixel_count: usize, minimum_code_size: u8) -> bool {
    let limit = super::literal_lzw_block_size(pixel_count, minimum_code_size).unwrap_or(usize::MAX);
    raw + raw.div_ceil(255) + 2 > limit
}

/// Split the raw code stream written at `output[start..start + raw_length]`
/// into 255-byte sub-blocks followed by the block terminator. The caller has
/// reserved room for one length byte per sub-block and the terminator.
pub(crate) fn frame_sub_blocks(output: &mut Vec<u8>, start: usize, raw_length: usize) {
    let block_count = raw_length.div_ceil(255);
    let final_length = start + raw_length + block_count + 1;
    debug_assert!(final_length <= output.capacity());
    // SAFETY: the reserved capacity holds the raw stream, which is moved
    // backwards into sub-blocks before any byte past it is read.
    unsafe { output.set_len(final_length) };
    for block in (0..block_count).rev() {
        let source = start + block * 255;
        let length = (raw_length - block * 255).min(255);
        let destination = start + block * 256;
        output.copy_within(source..source + length, destination + 1);
        output[destination] = length as u8;
    }
    output[final_length - 1] = 0;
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
    fn high_indices_in_the_tail_keep_their_bits() {
        let mut pixels = [0; 15];
        for (last, bits) in [(0, 2), (3, 2), (4, 3), (64, 7), (128, 8), (255, 8)] {
            pixels[14] = last;
            assert_eq!(image_code_size(&pixels, 8), bits);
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

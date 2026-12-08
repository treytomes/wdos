//! The kernel's memory map and its heap.
//!
//! The map is fixed in absolute addresses so an image is portable: what a
//! snapshot carries is the heap and the filesystem, never the screen geometry, so
//! restoring it into a different window size is legal.
//!
//! ```text
//!   0x00000  shadow stack and data — the linker's, pinned by the crate's config
//!   0x20000  the characters plane: PLANE_CELLS bytes, one code per cell
//!   0x30000  the attributes plane: PLANE_CELLS bytes, one CGA byte per cell
//!   0x40000  the heap: the session's tables, then bump-allocated upward
//! ```
//!
//! The session's arena, value table, frames and bindings are the heap's first
//! allocations (`table` in `src/lib.rs`), so they sit above the map and cannot
//! crowd the shadow stack pinned below it.
//!
//! The band holds two planes for a grid of up to 65,536 cells — 256x256, which is
//! larger than any console a 2560-wide window gives. A kernel whose grid does not
//! fit the planes paints nothing rather than running one plane into the other.
//!
//! The linker keeps the shadow stack and the data segment below `MAP_BASE`;
//! `boot` refuses a module whose image reached into the map, because that is a
//! build that broke the layout, not a program that ran out of room.

/// Bytes in one WebAssembly page: what a module's memory is counted in.
pub const PAGE: u32 = 65_536;

/// The first address the map owns: the linked image has to end at or below it.
pub const MAP_BASE: u32 = 0x2_0000;

/// The characters plane: one cell code per byte.
pub const CHARS: u32 = MAP_BASE;

/// The attributes plane: one CGA attribute per byte, the same cells as `CHARS`.
pub const ATTRS: u32 = 0x3_0000;

/// Cells each plane holds, and so the largest grid that can be painted.
pub const PLANE_CELLS: u32 = ATTRS - CHARS;

/// The heap's first byte, just above the band.
pub const HEAP_BASE: u32 = 0x4_0000;

/// The most the heap may grow to before an allocation fails: a runaway program
/// gets an error value rather than an exhausted memory.
pub const HEAP_LIMIT: u32 = 16 * 1024 * 1024;

/// Allocation alignment: an `f64` and a 64-bit header both need eight bytes.
const ALIGN: u32 = 8;

/// A bump allocator over the region above `HEAP_BASE`.
///
/// Nothing is ever freed; `reset` is the only way back, and only an image reload
/// or a boot calls it. A program that allocates in a loop runs into `HEAP_LIMIT`
/// and gets `None`, which the caller reports as an error value.
pub struct Heap {
    next: u32,
}

impl Heap {
    /// An empty heap, its first allocation at the map's heap base.
    pub const fn new() -> Self {
        Heap { next: HEAP_BASE }
    }

    /// Empty the heap. The bytes stay as they are; the next allocation hands out
    /// the same addresses again, which is why `reset_heap` in `src/lib.rs` — the
    /// kernel's only caller — forgets the session's tables and counters with it.
    pub(crate) fn reset(&mut self) {
        self.next = HEAP_BASE;
    }

    /// @returns where the next allocation starts: the mark an image carries
    pub(crate) fn mark(&self) -> u32 {
        self.next
    }

    /// Continue from a mark an image carried, so the bytes it holds sit where the
    /// addresses in it expect them.
    ///
    /// @param next the first free byte the image ended at
    pub(crate) fn resume(&mut self, next: u32) {
        self.next = next;
    }

    /// Allocate `bytes`, eight-byte aligned, if it still ends by `available`.
    ///
    /// Answers the address, or `None` without moving the heap when the region
    /// ends too soon, so the caller can grow memory and ask again. `available` is
    /// the memory size in bytes, which is what a caller has to read from the
    /// module anyway.
    pub fn alloc(&mut self, bytes: u32, available: u32) -> Option<u32> {
        let at = align8(self.next)?;
        let end = align8(at.checked_add(bytes)?)?;
        if end > available {
            return None;
        }
        self.next = end;
        Some(at)
    }
}

/// Round up to the allocation alignment, or `None` when that overflows.
fn align8(value: u32) -> Option<u32> {
    value.checked_add(ALIGN - 1).map(|sum| sum & !(ALIGN - 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allocations_do_not_overlap_and_are_aligned() {
        let mut heap = Heap::new();
        let available = HEAP_BASE + PAGE;

        let first = heap.alloc(1, available).expect("room for one byte");
        let second = heap.alloc(256, available).expect("room for a line");

        assert_eq!(first, HEAP_BASE, "the first block starts at the heap base");
        assert_eq!(first % ALIGN, 0);
        assert_eq!(second % ALIGN, 0);
        assert_eq!(second, first + ALIGN, "a one-byte block still takes an aligned slot");
    }

    #[test]
    fn a_failed_allocation_does_not_move_the_heap() {
        let mut heap = Heap::new();
        let room = HEAP_BASE + 64;

        assert_eq!(heap.alloc(64, room), Some(HEAP_BASE));
        assert_eq!(heap.alloc(64, room), None, "the region ends too soon");
        assert_eq!(heap.alloc(1, room), None, "and the heap did not creep past it");

        let grown = heap.alloc(64, room + PAGE).expect("a page is enough");
        assert_eq!(grown, HEAP_BASE + 64, "the next block starts where the last one ended");
    }

    #[test]
    fn reset_hands_out_the_same_addresses_and_overflow_is_refused() {
        let mut heap = Heap::new();
        let available = HEAP_BASE + PAGE;
        let first = heap.alloc(8, available);
        heap.reset();
        assert_eq!(heap.alloc(8, available), first);

        assert_eq!(heap.alloc(u32::MAX, u32::MAX), None, "a size that overflows is refused");
    }
}

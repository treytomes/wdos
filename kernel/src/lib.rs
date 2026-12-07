//! The stage-1 wdos kernel, compiled to `wasm32-unknown-unknown`.
//!
//! It is the same program as `src/os/kernel.js`: it stages its text in linear
//! memory, asks the host to print it by number, and reports the ABI it was built
//! against. `docs/os.md` is the ABI; `src/os/wasm.js` is the loader, which
//! checks the exports below before anything boots.
//!
//! `npm run wasm` builds this crate and writes `assets/wasm/wdos-kernel.wasm`.

#![no_std]

/// The ABI this kernel is built against, mirrored from `src/os/abi.js`.
const ABI_VERSION: i32 = 1;

/// Syscall numbers, mirrored from `src/os/abi.js`.
const SYSCALL_WRITE: i32 = 1;
const SYSCALL_TIME_MS: i32 = 2;
const SYSCALL_CLEAR: i32 = 3;

/// Bytes in one ABI page: what the banner counts.
const PAGE_SIZE: i32 = 4096;

/// Bytes in one WebAssembly page: what `memory.size` counts.
const WASM_PAGE: i32 = 65536;

// The host's single entry point, bound to `Host#syscall` by the loader.
#[link(wasm_import_module = "env")]
extern "C" {
    fn syscall(number: i32, first: i32, second: i32) -> i32;
}

/// A panic is a kernel bug, so it traps rather than pulling in `core::fmt`.
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// Print UTF-8 text through the write syscall.
fn puts(text: &str) {
    unsafe {
        syscall(SYSCALL_WRITE, text.as_ptr() as i32, text.len() as i32);
    }
}

/// Print an unsigned decimal, without an allocator or `core::fmt`.
fn print_u32(mut value: u32) {
    let mut digits = [0u8; 10];
    let mut length = 0;

    loop {
        digits[length] = b'0' + (value % 10) as u8;
        value /= 10;
        length += 1;
        if value == 0 {
            break;
        }
    }

    digits[..length].reverse();
    unsafe {
        syscall(SYSCALL_WRITE, digits.as_ptr() as i32, length as i32);
    }
}

/// The ABI this kernel was built against; the loader refuses a mismatch.
#[no_mangle]
pub extern "C" fn abi_version() -> i32 {
    ABI_VERSION
}

/// Boot: blank the console and announce the machine.
#[no_mangle]
pub extern "C" fn boot() {
    unsafe {
        syscall(SYSCALL_CLEAR, 0, 0);
    }

    puts("wdos kernel 0.1.0 (abi 1)\n");

    let bytes = core::arch::wasm32::memory_size(0) as u32 * WASM_PAGE as u32;
    puts("memory: ");
    print_u32(bytes / PAGE_SIZE as u32);
    puts(" pages, ");
    print_u32(bytes / 1024);
    puts(" KiB\n");

    puts("console: text layer, CP437\n");
    puts("ready.\n");
}

/// One unit of machine time: stage 1 schedules nothing, so a tick reads the clock.
#[no_mangle]
pub extern "C" fn tick() -> i32 {
    unsafe { syscall(SYSCALL_TIME_MS, 0, 0) }
}

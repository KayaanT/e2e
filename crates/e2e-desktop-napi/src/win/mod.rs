//! The Windows driver: UI Automation for the tree and the actions it offers,
//! window messages for keys and text sent to an app in the background,
//! `SendInput` for physical input, and `CreateProcessW` for launches. It
//! answers the calls the macOS driver answers, in the same shapes, so
//! `nodes.ts` and the engine read both alike.
//!
//! Coordinates are physical pixels: every blocking thread is per-monitor
//! DPI aware, so UI Automation, window rectangles, captures, and the pointer
//! share one space, and a capture's scale is 1.

pub mod actions;
mod hang;
pub mod input;
pub mod launch;
pub mod process;
mod roles;
pub mod snapshot;
pub mod system;
pub mod uia;
pub mod window_list;

use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext};

/// Readies the calling thread for the driver's work: it joins COM's multithreaded apartment, which UI Automation is
/// called from, and reads coordinates in physical pixels. Both hold for the thread's life, and a second call changes
/// nothing, so a blocking thread the runtime reuses is ready as it is.
pub fn prepare_thread() {
    unsafe {
        // S_FALSE when the thread is in the apartment already; a thread in another apartment keeps it, and UI Automation
        // still answers there.
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

/// UTF-16 text with a terminating NUL, for a `PCWSTR` argument.
pub(crate) fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// A caller's text as a `PCWSTR` argument, which ends at its first NUL: text with a NUL of its own is refused, not cut
/// short there.
pub(crate) fn text_arg(text: &str, what: &str) -> crate::failure::Outcome<Vec<u16>> {
    if text.contains('\0') {
        return Err(crate::failure::Failure::refused(
            crate::failure::codes::INVALID_ARGS,
            format!("{what}: the text holds a NUL character, which Windows reads as its end"),
        ));
    }
    Ok(wide(text))
}

/// The text of a UTF-16 buffer up to its first NUL.
pub(crate) fn from_wide(buffer: &[u16]) -> String {
    let end = buffer.iter().position(|unit| *unit == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end])
}

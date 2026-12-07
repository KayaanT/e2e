//! What the system says about the session (whether it is locked), and a
//! window's capture: the window draws itself into a bitmap (`PrintWindow`),
//! so another window over it is never in the image, and the image is cut to
//! the frame the window shows, which a snapshot measures its nodes from.

use super::hang;
use super::window_list::{self, Rect};
use crate::failure::{Failure, Outcome, codes};
use std::fs::File;
use std::io::BufWriter;
use std::time::Instant;
use windows::Win32::Foundation::{E_ACCESSDENIED, HANDLE, HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, HGDIOBJ,
    ReleaseDC, SelectObject,
};
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS, GetUserObjectInformationW, OpenInputDesktop, UOI_NAME,
};
use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsHungAppWindow, IsIconic, IsWindow, PW_RENDERFULLCONTENT};

/// Whether the session is locked: the desktop that takes input is the sign-in screen's, not the user's. `None` when
/// that cannot be told.
pub fn screen_locked() -> Option<bool> {
    let desktop = match unsafe { OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) } {
        Ok(desktop) => desktop,
        // Only the sign-in screen's desktop refuses this user.
        Err(error) if error.code() == E_ACCESSDENIED => return Some(true),
        Err(_) => return None,
    };
    let mut name = [0u16; 64];
    let mut needed = 0u32;
    let read = unsafe { GetUserObjectInformationW(HANDLE(desktop.0), UOI_NAME, Some(name.as_mut_ptr().cast()), (name.len() * 2) as u32, Some(&mut needed)) };
    unsafe {
        let _ = CloseDesktop(desktop);
    }
    read.ok()?;
    Some(!super::from_wide(&name).eq_ignore_ascii_case("Default"))
}

/// A window's pixels, top row first, four bytes (blue, green, red, unused) a pixel.
struct Capture {
    width: usize,
    height: usize,
    pixels: Vec<u8>,
}

/// Has the window draw itself, whole, into a bitmap of its full rectangle.
fn print(hwnd: windows::Win32::Foundation::HWND, width: i32, height: i32) -> Outcome<Capture> {
    let failed = |what: &str| Failure::refused(codes::ACTION_FAILED, format!("the window could not be captured: {what}"));
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err(failed("no screen device context"));
        }
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let previous = SelectObject(memory, HGDIOBJ(bitmap.0));
        let printed = PrintWindow(hwnd, memory, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();
        SelectObject(memory, previous);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative: rows top first.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = vec![0u8; width as usize * height as usize * 4];
        let rows = if printed { GetDIBits(memory, bitmap, 0, height as u32, Some(pixels.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS) } else { 0 };
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        if !printed {
            return Err(failed("the window did not draw itself"));
        }
        if rows != height {
            return Err(failed("its pixels could not be read"));
        }
        Ok(Capture { width: width as usize, height: height as usize, pixels })
    }
}

/// The part of a capture inside `frame`, which is measured on screen as the capture's `outer` rectangle is, as RGBA;
/// `None` when the two do not overlap, as when the window moved between the two reads.
fn cut(capture: &Capture, outer: Rect, frame: Rect) -> Option<(u32, u32, Vec<u8>)> {
    let span = |start: f64, length: f64, size: usize| {
        let from = start.max(0.0).min(size as f64) as usize;
        let to = (start + length).max(0.0).min(size as f64) as usize;
        (to > from).then_some((from, to - from))
    };
    let (left, width) = span(frame.x - outer.x, frame.width, capture.width)?;
    let (top, height) = span(frame.y - outer.y, frame.height, capture.height)?;
    let mut out = Vec::with_capacity(width * height * 4);
    for row in top..top + height {
        let start = (row * capture.width + left) * 4;
        for pixel in capture.pixels[start..start + width * 4].as_chunks::<4>().0 {
            // The bitmap's fourth byte is not alpha: a window is opaque.
            out.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
        }
    }
    Some((width as u32, height as u32, out))
}

fn write_png(path: &str, width: u32, height: u32, rgba: &[u8]) -> Outcome<()> {
    let failed = |error: &dyn std::fmt::Display| Failure::refused(codes::INTERNAL, format!("the capture could not be written: {error}"));
    let file = File::create(path).map_err(|error| failed(&error))?;
    let mut encoder = png::Encoder::new(BufWriter::new(file), width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|error| failed(&error))?;
    writer.write_image_data(rgba).map_err(|error| failed(&error))?;
    writer.finish().map_err(|error| failed(&error))
}

/// Captures a window into a PNG file, cut to the frame it shows; answers the image's scale, which is 1: snapshots
/// measure in the same physical pixels.
pub fn screenshot(window: u32, path: &str, deadline: Instant) -> Outcome<f64> {
    let hwnd = window_list::handle(window);
    if window == 0 || !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
        return Err(Failure::refused(codes::WINDOW_NOT_FOUND, format!("no window {window} is open")));
    }
    if unsafe { IsIconic(hwnd) }.as_bool() {
        return Err(Failure::refused(codes::ACTION_FAILED, "the window is minimized, so it shows nothing to capture"));
    }
    let mut rect = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(|error| Failure::refused(codes::WINDOW_NOT_FOUND, error.message()))?;
    let outer = Rect::from_rect(rect);
    let frame = window_list::frame(hwnd).unwrap_or(outer);
    if outer.width < 1.0 || outer.height < 1.0 {
        return Err(Failure::refused(codes::ACTION_FAILED, "the window has no area to capture"));
    }
    if Instant::now() >= deadline {
        return Err(Failure::timeout("the capture"));
    }
    // `PrintWindow` waits for the window to draw itself, with no time limit: a window Windows already reads as not
    // responding is not asked, and one that stops responding during the call is waited for until the deadline only. The
    // call then still runs, holding its bitmap, and no other capture of the window waits on it meanwhile.
    if unsafe { IsHungAppWindow(hwnd) }.as_bool() {
        return Err(hang::unresponsive("the window is not responding, so it cannot draw itself for a capture"));
    }
    let (window, width, height) = (hwnd.0 as isize, outer.width as i32, outer.height as i32);
    let wait = deadline.saturating_duration_since(Instant::now());
    // The helper thread may start once the deadline has passed; the window is then not asked to draw.
    let capture = match hang::bounded(hang::Kind::Capture, window, wait, move || {
        if Instant::now() >= deadline { Err(Failure::timeout("the capture")) } else { print(HWND(window as *mut _), width, height) }
    }) {
        hang::Bounded::Done(capture) => capture?,
        hang::Bounded::Busy => return Err(hang::unresponsive("an earlier capture of the window still waits for it to draw itself")),
        hang::Bounded::TimedOut => return Err(hang::unresponsive("the window did not draw itself for the capture in time")),
    };
    let (width, height, rgba) = cut(&capture, outer, frame).ok_or_else(|| Failure::refused(codes::ACTION_FAILED, "the window moved while it was captured"))?;
    write_png(path, width, height, &rgba)?;
    Ok(1.0)
}

#[cfg(test)]
mod tests {
    use super::{Capture, Rect, cut};

    #[test]
    fn cuts_the_invisible_borders_off_a_capture() {
        // A 4x3 capture whose frame leaves out a one-pixel border left, right, and bottom.
        let pixels: Vec<u8> = (0..12u8).flat_map(|index| [index, 0, 0, 0]).collect();
        let capture = Capture { width: 4, height: 3, pixels };
        let outer = Rect { x: 10.0, y: 20.0, width: 4.0, height: 3.0 };
        let frame = Rect { x: 11.0, y: 20.0, width: 2.0, height: 2.0 };
        let (width, height, rgba) = cut(&capture, outer, frame).expect("the frame is inside the capture");
        assert_eq!((width, height), (2, 2));
        // The blue byte moves to the third place, and alpha is opaque.
        assert_eq!(rgba.as_chunks::<4>().0.iter().map(|pixel| pixel[2]).collect::<Vec<_>>(), [1, 2, 5, 6]);
        assert!(rgba.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 255));
    }

    #[test]
    fn keeps_only_the_part_of_a_frame_inside_the_capture() {
        let pixels: Vec<u8> = (0..12u8).flat_map(|index| [index, 0, 0, 0]).collect();
        let capture = Capture { width: 4, height: 3, pixels };
        let outer = Rect { x: 10.0, y: 20.0, width: 4.0, height: 3.0 };
        // The frame starts one pixel left of and above the capture.
        let frame = Rect { x: 9.0, y: 19.0, width: 3.0, height: 3.0 };
        let (width, height, rgba) = cut(&capture, outer, frame).expect("the two overlap");
        assert_eq!((width, height), (2, 2));
        assert_eq!(rgba.as_chunks::<4>().0.iter().map(|pixel| pixel[2]).collect::<Vec<_>>(), [0, 1, 4, 5]);
    }

    #[test]
    fn refuses_a_frame_outside_the_capture() {
        let pixels: Vec<u8> = (0..12u8).flat_map(|index| [index, 0, 0, 0]).collect();
        let capture = Capture { width: 4, height: 3, pixels };
        let outer = Rect { x: 10.0, y: 20.0, width: 4.0, height: 3.0 };
        // The window moved right between the two reads: the frame starts past the capture's right edge.
        assert!(cut(&capture, outer, Rect { x: 20.0, y: 20.0, width: 4.0, height: 3.0 }).is_none());
        assert!(cut(&capture, outer, Rect { x: 10.0, y: 30.0, width: 4.0, height: 3.0 }).is_none());
        assert!(cut(&capture, outer, Rect { x: 2.0, y: 20.0, width: 4.0, height: 3.0 }).is_none());
    }
}

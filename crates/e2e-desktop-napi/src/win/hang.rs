//! Calls that wait on another app's thread with no time limit of their own: a focus change made as the app's own
//! thread, a window brought forward through the front app's input state, a window asked to draw itself. An app that
//! stops responding never answers them, so each runs on a thread of its own and is waited for up to a time. A call
//! still running then is left to finish, and holds its key until it does: no second call of its kind waits on the
//! same app meanwhile, so an app that stays hung holds one thread per kind, not one per attempt.

use crate::failure::{Failure, codes};
use std::sync::{Mutex, PoisonError, mpsc};
use std::time::Duration;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{IsHungAppWindow, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_NULL};

/// What a bounded call waits on.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// A focus or activation call made as the app's own thread: keyed by that thread.
    Focus,
    /// A window brought forward through the front app's input state: one at a time, whichever app is in front.
    Forward,
    /// A window drawn into a bitmap for a capture: keyed by the window.
    Capture,
}

/// The calls still running, by kind and key.
static RUNNING: Mutex<Vec<(Kind, isize)>> = Mutex::new(Vec::new());

/// How a bounded call ended.
pub enum Bounded<T> {
    /// It answered in time.
    Done(T),
    /// An earlier call of its kind still waits on the same app, so this one was not made.
    Busy,
    /// It did not answer in time; it still runs, and may yet take effect.
    TimedOut,
}

/// Runs `call` on a thread of its own and waits up to `wait` for it, unless a call of the same kind and key still runs.
pub fn bounded<T: Send + 'static>(kind: Kind, key: isize, wait: Duration, call: impl FnOnce() -> T + Send + 'static) -> Bounded<T> {
    {
        let mut running = RUNNING.lock().unwrap_or_else(PoisonError::into_inner);
        if running.contains(&(kind, key)) {
            return Bounded::Busy;
        }
        running.push((kind, key));
    }
    /// Gives the key back when the call's thread ends, however it ends.
    struct Release(Kind, isize);
    impl Drop for Release {
        fn drop(&mut self) {
            RUNNING.lock().unwrap_or_else(PoisonError::into_inner).retain(|entry| *entry != (self.0, self.1));
        }
    }
    let release = Release(kind, key);
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        // The key is given back before the answer is sent, so a caller that has the answer finds it free.
        let answer = {
            let _release = release;
            super::prepare_thread();
            call()
        };
        let _ = sender.send(answer);
    });
    match receiver.recv_timeout(wait) {
        Ok(answer) => Bounded::Done(answer),
        Err(_) => Bounded::TimedOut,
    }
}

/// Whether Windows reads the top-level window that holds `hwnd` as not responding: its thread has not taken a message
/// for some seconds.
pub fn hung(hwnd: HWND) -> bool {
    unsafe { IsHungAppWindow(super::window_list::root(hwnd)) }.as_bool()
}

/// Whether the thread of a window takes a message within `wait_ms`: an app inside a modal dialog does, one busy in a
/// handler does not.
pub fn answers(hwnd: HWND, wait_ms: u32) -> bool {
    let mut result = 0usize;
    unsafe { SendMessageTimeoutW(hwnd, WM_NULL, WPARAM(0), LPARAM(0), SMTO_ABORTIFHUNG, wait_ms, Some(&mut result)) }.0 != 0
}

/// A refusal because the app does not respond, which is safe to try again once it does.
pub fn unresponsive(message: impl Into<String>) -> Failure {
    Failure::refused(codes::APP_UNRESPONSIVE, message).with_details(serde_json::json!({ "retryable": true }))
}

#[cfg(test)]
mod tests {
    use super::{Bounded, Kind, bounded};
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn makes_no_second_call_while_the_first_still_runs() {
        let (release, held) = mpsc::channel::<()>();
        let first = bounded(Kind::Capture, -1, Duration::from_millis(20), move || held.recv().ok());
        assert!(matches!(first, Bounded::TimedOut));
        assert!(matches!(bounded(Kind::Capture, -1, Duration::from_millis(20), || ()), Bounded::Busy));
        // Another key, or another kind, is not held.
        assert!(matches!(bounded(Kind::Capture, -2, Duration::from_secs(5), || 7), Bounded::Done(7)));
        assert!(matches!(bounded(Kind::Focus, -1, Duration::from_secs(5), || 8), Bounded::Done(8)));
        release.send(()).expect("the first call still waits");
        // Once the first call ends, its key is free again.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            match bounded(Kind::Capture, -1, Duration::from_secs(5), || 9) {
                Bounded::Done(9) => break,
                _ if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                _ => panic!("the key stayed held after the call ended"),
            }
        }
    }

    #[test]
    fn frees_the_key_before_the_caller_has_the_answer() {
        for _ in 0..200 {
            assert!(matches!(bounded(Kind::Capture, -3, Duration::from_secs(5), || 1), Bounded::Done(1)));
            assert!(matches!(bounded(Kind::Capture, -3, Duration::from_secs(5), || 2), Bounded::Done(2)));
        }
    }
}

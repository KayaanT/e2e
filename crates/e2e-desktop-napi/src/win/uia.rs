//! UI Automation: the one client object every thread shares, the element
//! handle refs keep, and the reading of a property's `VARIANT` and of a
//! failed call's `HRESULT`.

use crate::failure::{Failure, codes};
use std::sync::OnceLock;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
use windows::Win32::System::Variant::{VARIANT, VT_BOOL, VT_BSTR, VT_I4, VT_R8, VariantClear};
use windows::Win32::UI::Accessibility::{CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationElement, UIA_PROPERTY_ID};
use windows::core::{HRESULT, Interface};

/// How long UI Automation waits for an app to answer one request, in milliseconds. An app that does not answer in
/// time fails the request with `UIA_E_TIMEOUT`, which reads as a stall the next read may get past.
const TRANSACTION_TIMEOUT_MS: u32 = 2_000;

/// How long UI Automation waits to reach an app's provider at all.
const CONNECTION_TIMEOUT_MS: u32 = 2_000;

pub const UIA_E_ELEMENTNOTENABLED: HRESULT = HRESULT(0x8004_0200_u32 as i32);
pub const UIA_E_ELEMENTNOTAVAILABLE: HRESULT = HRESULT(0x8004_0201_u32 as i32);
pub const UIA_E_TIMEOUT: HRESULT = HRESULT(0x8013_1505_u32 as i32);
pub const UIA_E_INVALIDOPERATION: HRESULT = HRESULT(0x8013_1509_u32 as i32);
/// The app's provider went away: its process ended, or the element's window was destroyed.
const RPC_E_DISCONNECTED: HRESULT = HRESULT(0x8001_0108_u32 as i32);
const CO_E_OBJNOTCONNECTED: HRESULT = HRESULT(0x8004_01FD_u32 as i32);
const RPC_S_SERVER_UNAVAILABLE: HRESULT = HRESULT(0x8007_06BA_u32 as i32);
const RPC_E_CALL_REJECTED: HRESULT = HRESULT(0x8001_0001_u32 as i32);
const RPC_E_SERVERCALL_RETRYLATER: HRESULT = HRESULT(0x8001_010A_u32 as i32);
const E_NOTIMPL: HRESULT = HRESULT(0x8000_4001_u32 as i32);
const E_NOINTERFACE: HRESULT = HRESULT(0x8000_4002_u32 as i32);

/// A COM pointer that may cross threads: every thread the driver calls UI Automation from is in the multithreaded
/// apartment, where an interface pointer is valid on any of them.
#[derive(Clone)]
pub struct Shared<T>(pub T);

// SAFETY: the pointers are only used from threads in the multithreaded apartment (`prepare_thread`), where COM objects
// are free-threaded; UI Automation's client objects are.
unsafe impl<T: windows::core::Interface> Send for Shared<T> {}
unsafe impl<T: windows::core::Interface> Sync for Shared<T> {}

/// The UI Automation client, created once for the process. A creation that failed is not kept: the next call tries
/// again. Two threads that both find none may both create one; the first kept is the one every caller gets.
pub fn automation() -> Result<IUIAutomation, Failure> {
    static CLIENT: OnceLock<Shared<IUIAutomation>> = OnceLock::new();
    if let Some(shared) = CLIENT.get() {
        return Ok(shared.0.clone());
    }
    let created: windows::core::Result<IUIAutomation> = unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) };
    let created = created.map_err(|error| Failure::refused(codes::INTERNAL, format!("UI Automation could not be started: {}", error.message())))?;
    if let Ok(timed) = created.cast::<IUIAutomation2>() {
        unsafe {
            let _ = timed.SetConnectionTimeout(CONNECTION_TIMEOUT_MS);
            let _ = timed.SetTransactionTimeout(TRANSACTION_TIMEOUT_MS);
        }
    }
    Ok(CLIENT.get_or_init(|| Shared(created)).0.clone())
}

/// One element a snapshot read, which a ref names until its control goes.
#[derive(Clone)]
pub struct Element(pub Shared<IUIAutomationElement>);

impl Element {
    pub fn new(element: IUIAutomationElement) -> Self {
        Element(Shared(element))
    }

    pub fn raw(&self) -> &IUIAutomationElement {
        &self.0.0
    }

    /// The element's own window, when its control has one: a Win32 control does, a WPF or UWP one does not.
    pub fn native_window(&self) -> Option<HWND> {
        let hwnd = unsafe { self.raw().CurrentNativeWindowHandle() }.ok()?;
        (!hwnd.is_invalid()).then_some(hwnd)
    }

    /// Whether the element still stands for a control: one whose control went answers `UIA_E_ELEMENTNOTAVAILABLE`.
    pub fn alive(&self) -> Result<(), HRESULT> {
        unsafe { self.raw().CurrentProcessId() }.map(|_| ()).map_err(|error| error.code())
    }
}

/// Whether a failed call says the element, or the app behind it, is gone.
pub fn gone(code: HRESULT) -> bool {
    matches!(code, UIA_E_ELEMENTNOTAVAILABLE | RPC_E_DISCONNECTED | CO_E_OBJNOTCONNECTED | RPC_S_SERVER_UNAVAILABLE)
}

/// Whether a failed call says the app did not answer in time, which a later call may get past.
pub fn stalled(code: HRESULT) -> bool {
    matches!(code, UIA_E_TIMEOUT | RPC_E_CALL_REJECTED | RPC_E_SERVERCALL_RETRYLATER)
}

/// Whether a failed call says the element does not take it at all.
pub fn unsupported(code: HRESULT) -> bool {
    matches!(code, E_NOTIMPL | E_NOINTERFACE | UIA_E_INVALIDOPERATION)
}

/// The failure for a call that sent nothing: a stale ref for a gone element, a retryable stall for an app that did not
/// answer, and a refusal otherwise.
pub fn refused(error: &windows::core::Error, what: &str) -> Failure {
    let code = error.code();
    if gone(code) {
        Failure::refused(codes::STALE_REF, format!("{what}: the element no longer exists"))
    } else if stalled(code) {
        Failure::refused(codes::APP_UNRESPONSIVE, format!("{what}: the app did not answer in time")).with_details(serde_json::json!({ "retryable": true }))
    } else if code == UIA_E_ELEMENTNOTENABLED {
        Failure::refused(codes::ACTION_FAILED, format!("{what}: the control is disabled"))
    } else if unsupported(code) {
        Failure::refused(codes::ACTION_NOT_SUPPORTED, format!("{what}: the control does not take it ({})", error.message()))
    } else {
        Failure::refused(codes::ACTION_FAILED, format!("{what}: {}", error.message()))
    }
}

/// The failure for a call that may have reached the app: one that was refused outright (a disabled element, one that
/// does not take the call) sent nothing; anything else may have. An element or app that went away during the call may
/// have gone because of it (a button that closes its window), so that is no refusal.
pub fn failed(error: &windows::core::Error, what: &str) -> Failure {
    let code = error.code();
    if code == UIA_E_ELEMENTNOTENABLED || unsupported(code) {
        return refused(error, what);
    }
    if gone(code) {
        return refused(error, what).delivered();
    }
    Failure::unconfirmed(codes::ACTION_FAILED, format!("{what}: {}", error.message()))
}

/// A property's value, read out of its `VARIANT`.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Empty,
    Bool(bool),
    Int(i32),
    Number(f64),
    Text(String),
    /// A type the driver does not read, or the provider's "not supported" sentinel.
    Other,
}

impl Value {
    pub fn text(&self) -> Option<&str> {
        match self {
            Value::Text(text) => Some(text),
            _ => None,
        }
    }

    pub fn boolean(&self) -> Option<bool> {
        match self {
            Value::Bool(value) => Some(*value),
            _ => None,
        }
    }

    pub fn int(&self) -> Option<i32> {
        match self {
            Value::Int(value) => Some(*value),
            _ => None,
        }
    }

    pub fn number(&self) -> Option<f64> {
        match self {
            Value::Number(value) => Some(*value),
            Value::Int(value) => Some(f64::from(*value)),
            _ => None,
        }
    }
}

/// Reads a `VARIANT` and frees what it holds.
fn take(mut variant: VARIANT) -> Value {
    let value = unsafe {
        let inner = &variant.Anonymous.Anonymous;
        match inner.vt {
            VT_BOOL => Value::Bool(inner.Anonymous.boolVal.as_bool()),
            VT_I4 => Value::Int(inner.Anonymous.lVal),
            VT_R8 => Value::Number(inner.Anonymous.dblVal),
            VT_BSTR => Value::Text(String::from_utf16_lossy(&inner.Anonymous.bstrVal)),
            vt if vt.0 == 0 => Value::Empty,
            _ => Value::Other,
        }
    };
    unsafe {
        let _ = VariantClear(&mut variant);
    }
    value
}

/// A property of an element as the cache read it.
pub fn cached(element: &IUIAutomationElement, property: UIA_PROPERTY_ID) -> Value {
    match unsafe { element.GetCachedPropertyValue(property) } {
        Ok(variant) => take(variant),
        Err(_) => Value::Empty,
    }
}

/// A property of an element, read from the app now.
pub fn current(element: &IUIAutomationElement, property: UIA_PROPERTY_ID) -> Result<Value, windows::core::Error> {
    unsafe { element.GetCurrentPropertyValue(property) }.map(take)
}

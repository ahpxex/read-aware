//! How this device names itself in the account's device list (the relay's
//! `/v1/devices`, see docs/architecture/sync-engine.md): the name a person
//! would recognize their device by, and its platform.
//!
//! - macOS: the computer name from Sharing settings ("Ada's MacBook Pro").
//! - Windows: the computer name (`COMPUTERNAME`, as Settings → System shows it).
//! - Linux: the pretty hostname from `/etc/machine-info` when one is set
//!   (what desktop settings let a user type), else the hostname.
//! - iOS: the model family ("iPhone", "iPad"). The user-given name is
//!   generic since iOS 16 without an entitlement Apple grants case by case.
//! - Android: manufacturer and model ("Google Pixel 8", "Samsung SM-S918B").
//!
//! `name` is `None` when the platform would not say; the list then names the
//! device by its platform, in the reader's language.

use schemars::JsonSchema;
use serde::Serialize;

use crate::error::CommandError;

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentity {
    pub name: Option<String>,
    /// The relay's platform vocabulary (core `DEVICE_PLATFORMS`).
    pub platform: &'static str,
}

#[cfg(target_os = "macos")]
const PLATFORM: &str = "macos";
#[cfg(target_os = "windows")]
const PLATFORM: &str = "windows";
#[cfg(target_os = "ios")]
const PLATFORM: &str = "ios";
#[cfg(target_os = "android")]
const PLATFORM: &str = "android";
#[cfg(not(any(
    target_os = "macos",
    target_os = "windows",
    target_os = "ios",
    target_os = "android"
)))]
const PLATFORM: &str = "linux";

pub fn read() -> DeviceIdentity {
    DeviceIdentity {
        name: device_name(),
        platform: PLATFORM,
    }
}

/// A JNI attach on Android and a system call or file read elsewhere:
/// blocking work, off the async executor.
#[crate::ipc::contract]
#[tauri::command]
pub async fn device_identity() -> Result<DeviceIdentity, CommandError> {
    crate::storage::blocking("device_identity", || Ok(read())).await
}

#[cfg(target_os = "macos")]
fn device_name() -> Option<String> {
    mac::computer_name()
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void};

    type CFStringRef = *const c_void;
    const UTF8: u32 = 0x0800_0100;

    #[link(name = "SystemConfiguration", kind = "framework")]
    extern "C" {
        fn SCDynamicStoreCopyComputerName(store: *const c_void, encoding: *mut u32) -> CFStringRef;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringGetLength(string: CFStringRef) -> isize;
        fn CFStringGetMaximumSizeForEncoding(length: isize, encoding: u32) -> isize;
        fn CFStringGetCString(
            string: CFStringRef,
            buffer: *mut c_char,
            size: isize,
            encoding: u32,
        ) -> u8;
        fn CFRelease(object: *const c_void);
    }

    /// The Sharing-settings computer name. `SCDynamicStoreCopyComputerName`
    /// reads the local configuration store: no network, unlike `NSHost`.
    pub fn computer_name() -> Option<String> {
        // SAFETY: a null store asks for a temporary session; the returned
        // string is owned by us (Copy rule) and released below.
        let name =
            unsafe { SCDynamicStoreCopyComputerName(std::ptr::null(), std::ptr::null_mut()) };
        if name.is_null() {
            return None;
        }
        // SAFETY: `name` is a live CFString until the CFRelease below, and
        // the buffer holds the size CoreFoundation says UTF-8 can need, plus
        // the terminating NUL.
        let text = unsafe {
            let size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(name), UTF8) + 1;
            let mut buffer = vec![0 as c_char; usize::try_from(size).unwrap_or(0).max(1)];
            let copied = CFStringGetCString(name, buffer.as_mut_ptr(), size, UTF8) != 0;
            CFRelease(name);
            copied.then(|| {
                std::ffi::CStr::from_ptr(buffer.as_ptr())
                    .to_string_lossy()
                    .into_owned()
            })
        };
        text.and_then(crate::os_facts::non_empty)
    }
}

#[cfg(target_os = "windows")]
fn device_name() -> Option<String> {
    std::env::var("COMPUTERNAME")
        .ok()
        .and_then(crate::os_facts::non_empty)
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "windows",
    target_os = "ios",
    target_os = "android"
)))]
fn device_name() -> Option<String> {
    std::fs::read_to_string("/etc/machine-info")
        .ok()
        .and_then(|info| machine_info_pretty_hostname(&info))
        .or_else(hostname)
}

/// `PRETTY_HOSTNAME` from a machine-info file (systemd's `hostnamectl
/// --pretty`), unquoted.
#[cfg_attr(
    any(
        target_os = "macos",
        target_os = "windows",
        target_os = "ios",
        target_os = "android"
    ),
    allow(dead_code)
)]
fn machine_info_pretty_hostname(info: &str) -> Option<String> {
    info.lines().find_map(|line| {
        let value = line.strip_prefix("PRETTY_HOSTNAME=")?;
        crate::os_facts::non_empty(value.trim().trim_matches(['"', '\'']).to_owned())
    })
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "windows",
    target_os = "ios",
    target_os = "android"
)))]
fn hostname() -> Option<String> {
    let mut buffer = [0u8; 256];
    // SAFETY: `gethostname` writes at most `buffer.len()` bytes into it.
    if unsafe { libc::gethostname(buffer.as_mut_ptr().cast(), buffer.len()) } != 0 {
        return None;
    }
    let end = buffer
        .iter()
        .position(|&byte| byte == 0)
        .unwrap_or(buffer.len());
    crate::os_facts::non_empty(String::from_utf8_lossy(&buffer[..end]).into_owned())
}

#[cfg(target_os = "ios")]
fn device_name() -> Option<String> {
    // A simulator reports the Mac's architecture as its machine; the model it
    // simulates is in its environment.
    let machine = std::env::var("SIMULATOR_MODEL_IDENTIFIER")
        .ok()
        .or_else(|| crate::os_facts::apple_sysctl("hw.machine"))?;
    apple_model_family(&machine).map(str::to_owned)
}

/// "iPhone16,2" → "iPhone": the family of a hardware model identifier.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn apple_model_family(identifier: &str) -> Option<&'static str> {
    if identifier.starts_with("iPhone") {
        Some("iPhone")
    } else if identifier.starts_with("iPad") {
        Some("iPad")
    } else if identifier.starts_with("iPod") {
        Some("iPod touch")
    } else {
        None
    }
}

#[cfg(target_os = "android")]
fn device_name() -> Option<String> {
    use crate::display_profile::build_field;
    let (manufacturer, model) = crate::os_facts::with_build_env(|env| {
        (build_field(env, "MANUFACTURER"), build_field(env, "MODEL"))
    })?;
    android_device_name(&manufacturer, &model)
}

/// "samsung" + "SM-S918B" → "Samsung SM-S918B"; a model that already names
/// its maker ("Xiaomi 14") stands alone.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn android_device_name(manufacturer: &str, model: &str) -> Option<String> {
    let manufacturer = manufacturer.trim();
    let model = model.trim();
    if model.is_empty() {
        return crate::os_facts::non_empty(capitalized(manufacturer));
    }
    if manufacturer.is_empty()
        || model
            .to_lowercase()
            .starts_with(&manufacturer.to_lowercase())
    {
        return Some(model.to_owned());
    }
    Some(format!("{} {model}", capitalized(manufacturer)))
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn capitalized(word: &str) -> String {
    let mut chars = word.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_this_desktop() {
        let identity = read();
        assert_eq!(identity.platform, PLATFORM);
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
        assert!(
            identity
                .name
                .as_deref()
                .is_some_and(|name| !name.trim().is_empty()),
            "{identity:?}"
        );
    }

    #[test]
    fn apple_models_are_named_by_family() {
        assert_eq!(apple_model_family("iPhone16,2"), Some("iPhone"));
        assert_eq!(apple_model_family("iPad13,1"), Some("iPad"));
        assert_eq!(apple_model_family("iPod9,1"), Some("iPod touch"));
        assert_eq!(apple_model_family("arm64"), None);
    }

    #[test]
    fn android_names_carry_the_maker_once() {
        assert_eq!(
            android_device_name("samsung", "SM-S918B").as_deref(),
            Some("Samsung SM-S918B")
        );
        assert_eq!(
            android_device_name("Google", "Pixel 8").as_deref(),
            Some("Google Pixel 8")
        );
        assert_eq!(
            android_device_name("Xiaomi", "Xiaomi 14").as_deref(),
            Some("Xiaomi 14")
        );
        assert_eq!(
            android_device_name("", "Pixel 8").as_deref(),
            Some("Pixel 8")
        );
        assert_eq!(
            android_device_name("OnePlus", " ").as_deref(),
            Some("OnePlus")
        );
        assert_eq!(android_device_name(" ", ""), None);
    }

    #[test]
    fn machine_info_pretty_hostname_is_unquoted() {
        let info = "ICON_NAME=computer-laptop\nPRETTY_HOSTNAME=\"Ada's Laptop\"\n";
        assert_eq!(
            machine_info_pretty_hostname(info).as_deref(),
            Some("Ada's Laptop")
        );
        assert_eq!(machine_info_pretty_hostname("CHASSIS=laptop\n"), None);
        assert_eq!(machine_info_pretty_hostname("PRETTY_HOSTNAME=\n"), None);
    }
}

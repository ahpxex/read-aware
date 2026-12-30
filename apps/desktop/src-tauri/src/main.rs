// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "windows")]
    if let Some(code) = read_aware_desktop_lib::uninstaller_request() {
        std::process::exit(code);
    }
    read_aware_desktop_lib::run()
}

//! How this process was launched: by a runner into an isolated profile, or
//! normally (a developer's `tauri dev`).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use tauri::{AppHandle, Manager, Runtime};

/// Where to write the session file. Without it, the session is published in
/// the app's cache directory, which is private to the user and keyed by
/// identity, so tools find a running dev app by its identifier
/// (`defaultSessionPath` in the `understudy` package).
const SESSION_ENV: &str = "UNDERSTUDY_SESSION";
/// The profile root of an isolated instance.
const ROOT_ENV: &str = "UNDERSTUDY_ROOT";
/// Initial viewport of an isolated instance, `<width>x<height>` in CSS pixels.
const VIEWPORT_ENV: &str = "UNDERSTUDY_VIEWPORT";

struct Launch {
    session_file: Option<PathBuf>,
    root: Option<PathBuf>,
    viewport: Option<(f64, f64)>,
}

static LAUNCH: OnceLock<Launch> = OnceLock::new();
static VALIDATED: AtomicBool = AtomicBool::new(false);

fn launch() -> &'static Launch {
    LAUNCH.get_or_init(|| Launch {
        session_file: non_empty_path(SESSION_ENV),
        root: non_empty_path(ROOT_ENV),
        viewport: std::env::var(VIEWPORT_ENV)
            .ok()
            .and_then(|value| parse_viewport(&value)),
    })
}

fn non_empty_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// Whether this process is a runner's isolated instance.
pub fn isolated() -> bool {
    launch().root.is_some()
}

/// The profile root of an isolated instance.
pub fn isolation_root() -> Option<&'static Path> {
    launch().root.as_deref()
}

pub(crate) fn session_file() -> Option<&'static Path> {
    launch().session_file.as_deref()
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn viewport() -> Option<(f64, f64)> {
    launch().viewport
}

/// Refuses an isolated launch that could reach a real profile. Call it before
/// building the app, so no plugin opens anything first; the plugin refuses to
/// start an isolated instance that was not validated.
///
/// `isolation_identifier` is the identity the app reserves for isolated test
/// runs (`None`: this build refuses them). Requiring it keeps state that is
/// keyed by identity rather than by profile, such as keychain items or
/// single-instance sockets, apart from the real app's even if a stray
/// environment variable starts an isolated launch.
pub fn validate(config: &tauri::Config, isolation_identifier: Option<&str>) -> Result<(), String> {
    let launch = launch();
    let Some(root) = &launch.root else {
        return Ok(());
    };
    if std::env::var_os(VIEWPORT_ENV).is_some() && launch.viewport.is_none() {
        return Err(format!("{VIEWPORT_ENV} must be <width>x<height>"));
    }
    if isolation_identifier != Some(config.identifier.as_str()) {
        return Err(format!(
            "{ROOT_ENV} requires the identity this app reserves for isolated runs, not {}",
            config.identifier
        ));
    }
    if cfg!(windows) {
        return Err("isolated profiles are not supported on Windows".into());
    }
    let root = root
        .canonicalize()
        .map_err(|error| format!("{ROOT_ENV} is unavailable: {error}"))?;
    let mut redirected = vec!["HOME"];
    if cfg!(target_os = "macos") {
        // Foundation, and with it WebKit's website data, reads this one.
        redirected.push("CFFIXED_USER_HOME");
    }
    if cfg!(target_os = "linux") {
        redirected.extend(["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]);
    }
    for name in redirected {
        let inside = std::env::var_os(name)
            .map(PathBuf::from)
            .and_then(|path| path.canonicalize().ok())
            .is_some_and(|path| path.starts_with(&root));
        if !inside {
            return Err(format!(
                "{name} must point inside {ROOT_ENV} ({})",
                root.display()
            ));
        }
    }
    VALIDATED.store(true, Ordering::Release);
    Ok(())
}

/// `validate` checked the environment; this checks what Tauri actually
/// resolved from it, before the app stores anything.
pub(crate) fn check_resolved_paths<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<(), Box<dyn std::error::Error>> {
    let Some(root) = &launch().root else {
        return Ok(());
    };
    if !VALIDATED.load(Ordering::Acquire) {
        return Err(
            "an isolated launch needs tauri_plugin_understudy::validate before the app is built"
                .into(),
        );
    }
    // The directories may not exist yet, so compare them with the root both
    // as given and as resolved (macOS /var → /private/var).
    let resolved = root.canonicalize()?;
    let paths = app.path();
    for dir in [paths.app_data_dir()?, paths.app_cache_dir()?] {
        if !dir.starts_with(root) && !dir.starts_with(&resolved) {
            return Err(format!(
                "the isolated app directory {} lies outside {}",
                dir.display(),
                root.display()
            )
            .into());
        }
    }
    Ok(())
}

fn parse_viewport(value: &str) -> Option<(f64, f64)> {
    let (width, height) = value.split_once('x')?;
    let width: f64 = width.trim().parse().ok()?;
    let height: f64 = height.trim().parse().ok()?;
    (width.is_finite() && height.is_finite() && width >= 1.0 && height >= 1.0)
        .then_some((width, height))
}

#[cfg(test)]
mod tests {
    use super::parse_viewport;

    #[test]
    fn viewport_accepts_only_positive_sizes() {
        assert_eq!(parse_viewport("1280x800"), Some((1280.0, 800.0)));
        assert_eq!(parse_viewport(" 900 x 600 "), Some((900.0, 600.0)));
        assert_eq!(parse_viewport("0x600"), None);
        assert_eq!(parse_viewport("1280"), None);
        assert_eq!(parse_viewport("NaNx600"), None);
    }
}

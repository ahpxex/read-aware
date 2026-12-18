//! The loopback HTTP endpoint. Clients authenticate with the bearer token from
//! the session file; requests carrying `Origin` (any browser page) or another
//! `Host` are refused.
//!
//! | Request | Body | Answer |
//! | --- | --- | --- |
//! | `GET /v1/session` | | identifier, pid, windows, isolation |
//! | `POST /v1/eval` | `{ expression, window?, timeoutMs? }` | `{ value }` |
//! | `POST /v1/screenshot` | `{ window?, format? }` | PNG or JPEG bytes |
//! | `POST /v1/window` | `{ window?, size?: { width, height } }` | window geometry |
//! | `POST /v1/quit` | | 202, then the app's quit hook |
//!
//! Failures answer `{ error: { code, message } }` with codes `understudy/*`.

use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

use crate::eval::{self, EvalError};
use crate::QuitHook;

const SESSION_VERSION: u32 = 1;
const MAX_BODY: usize = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The session clients connect with. It is published (again after each
/// reload, unchanged) once the main page has loaded, so a client never finds
/// an endpoint that cannot reach the page yet, and removed when the app exits.
pub struct Session {
    file: PathBuf,
    contents: String,
}

impl Session {
    pub fn publish(&self) -> std::io::Result<()> {
        crate::files::write_private(&self.file, self.contents.as_bytes())?;
        log::info!("understudy: session published at {}", self.file.display());
        Ok(())
    }

    pub fn unpublish(&self) {
        if let Err(error) = std::fs::remove_file(&self.file) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!(
                    "understudy: could not remove {}: {error}",
                    self.file.display()
                );
            }
        }
    }
}

pub struct Options<R: Runtime> {
    pub file: PathBuf,
    pub main_window: String,
    pub on_quit: QuitHook<R>,
}

struct Server<R: Runtime> {
    app: AppHandle<R>,
    port: u16,
    token_hash: [u8; 32],
    main_window: String,
    on_quit: QuitHook<R>,
}

/// Binds the endpoint on an ephemeral loopback port and serves it.
pub fn start<R: Runtime>(
    app: AppHandle<R>,
    options: Options<R>,
) -> Result<Session, Box<dyn std::error::Error>> {
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let token = new_token();
    let server = Arc::new(Server {
        app: app.clone(),
        port,
        token_hash: Sha256::digest(token.as_bytes()).into(),
        main_window: options.main_window,
        on_quit: options.on_quit,
    });
    tauri::async_runtime::spawn(async move {
        let listener = match tokio::net::TcpListener::from_std(listener) {
            Ok(listener) => listener,
            Err(error) => {
                log::error!("understudy: endpoint unavailable: {error}");
                return;
            }
        };
        let router = Router::new().fallback(handle::<R>).with_state(server);
        if let Err(error) = axum::serve(listener, router).await {
            log::error!("understudy: endpoint stopped: {error}");
        }
    });
    let session = json!({
        "version": SESSION_VERSION,
        "pid": std::process::id(),
        "port": port,
        "token": token,
        "identifier": app.config().identifier,
        "isolated": crate::isolated(),
        "root": crate::isolation_root(),
    });
    log::info!("understudy: endpoint on 127.0.0.1:{port}");
    Ok(Session {
        file: options.file,
        contents: session.to_string(),
    })
}

/// 256 random bits as 64 hex characters.
fn new_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// A request from a local program addressed to this loopback port. Browsers
/// always send `Origin` on cross-origin requests, so any page is refused even
/// when it guesses the port (DNS rebinding changes `Host` and fails too).
fn is_direct_loopback(headers: &HeaderMap, port: u16) -> bool {
    let host = headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok())
        .unwrap_or("");
    (host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}"))
        && !headers.contains_key(header::ORIGIN)
}

/// Whether the request carries the token whose SHA-256 is `token_hash`.
/// Comparing hashes avoids leaking the token's common prefix through timing.
fn bearer_matches(headers: &HeaderMap, token_hash: &[u8; 32]) -> bool {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("");
    token.len() == 64 && <[u8; 32]>::from(Sha256::digest(token.as_bytes())) == *token_hash
}

struct Failure {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl Failure {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let body = json!({ "error": { "code": self.code, "message": self.message } });
        no_store((self.status, Json(body)).into_response())
    }
}

impl From<EvalError> for Failure {
    fn from(error: EvalError) -> Self {
        match error {
            EvalError::Script(message) => Failure::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "understudy/script-error",
                message,
            ),
            EvalError::Navigated => Failure::new(
                StatusCode::CONFLICT,
                "understudy/navigated",
                "The page was replaced before the script finished.",
            ),
            EvalError::Timeout => Failure::new(
                StatusCode::REQUEST_TIMEOUT,
                "understudy/timeout",
                "The script did not finish in time.",
            ),
            EvalError::Unavailable(message) => Failure::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "understudy/unavailable",
                message,
            ),
        }
    }
}

fn no_store(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert("x-content-type-options", "nosniff".parse().unwrap());
    response
}

async fn handle<R: Runtime>(State(server): State<Arc<Server<R>>>, request: Request) -> Response {
    match route(&server, request).await {
        Ok(response) => no_store(response),
        Err(failure) => failure.into_response(),
    }
}

async fn route<R: Runtime>(server: &Server<R>, request: Request) -> Result<Response, Failure> {
    let headers = request.headers();
    if !is_direct_loopback(headers, server.port) {
        return Err(Failure::new(
            StatusCode::FORBIDDEN,
            "understudy/forbidden",
            "Only direct local clients are supported.",
        ));
    }
    if !bearer_matches(headers, &server.token_hash) {
        return Err(Failure::new(
            StatusCode::UNAUTHORIZED,
            "understudy/unauthorized",
            "The session token is missing or wrong.",
        ));
    }
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    let body = axum::body::to_bytes(request.into_body(), MAX_BODY)
        .await
        .map_err(|error| {
            Failure::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "understudy/invalid-request",
                error.to_string(),
            )
        })?;
    match (method, path.as_str()) {
        (Method::GET, "/v1/session") => Ok(Json(session(&server.app)).into_response()),
        (Method::POST, "/v1/eval") => evaluate(server, parse(&body)?).await,
        (Method::POST, "/v1/screenshot") => screenshot(server, parse(&body)?).await,
        (Method::POST, "/v1/window") => window_geometry(server, parse(&body)?),
        (Method::POST, "/v1/quit") => {
            quit(server.app.clone(), server.on_quit.clone());
            Ok(StatusCode::ACCEPTED.into_response())
        }
        _ => Err(Failure::new(
            StatusCode::NOT_FOUND,
            "understudy/not-found",
            format!("No route for {path}"),
        )),
    }
}

fn parse<T: for<'de> Deserialize<'de>>(body: &[u8]) -> Result<T, Failure> {
    let body = if body.is_empty() {
        b"{}".as_slice()
    } else {
        body
    };
    serde_json::from_slice(body).map_err(|error| {
        Failure::new(
            StatusCode::BAD_REQUEST,
            "understudy/invalid-request",
            error.to_string(),
        )
    })
}

fn window<R: Runtime>(
    server: &Server<R>,
    label: Option<&str>,
) -> Result<WebviewWindow<R>, Failure> {
    let label = label.unwrap_or(&server.main_window);
    server.app.get_webview_window(label).ok_or_else(|| {
        Failure::new(
            StatusCode::NOT_FOUND,
            "understudy/no-window",
            format!("No window labelled {label}"),
        )
    })
}

fn session<R: Runtime>(app: &AppHandle<R>) -> Value {
    let windows: Vec<String> = app.webview_windows().keys().cloned().collect();
    json!({
        "version": SESSION_VERSION,
        "pid": std::process::id(),
        "identifier": app.config().identifier,
        "isolated": crate::isolated(),
        "root": crate::isolation_root(),
        "windows": windows,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EvalRequest {
    expression: String,
    window: Option<String>,
    timeout_ms: Option<u64>,
}

async fn evaluate<R: Runtime>(
    server: &Server<R>,
    request: EvalRequest,
) -> Result<Response, Failure> {
    let window = window(server, request.window.as_deref())?;
    let timeout = request
        .timeout_ms
        .map(Duration::from_millis)
        .unwrap_or(DEFAULT_TIMEOUT)
        .min(MAX_TIMEOUT);
    let value = eval::evaluate(&window, &request.expression, timeout).await?;
    Ok(Json(json!({ "value": value })).into_response())
}

#[derive(Deserialize, Clone, Copy, Default, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    #[default]
    Png,
    Jpeg,
}

#[derive(Deserialize)]
struct ScreenshotRequest {
    window: Option<String>,
    #[serde(default)]
    format: ImageFormat,
}

async fn screenshot<R: Runtime>(
    server: &Server<R>,
    request: ScreenshotRequest,
) -> Result<Response, Failure> {
    let window = window(server, request.window.as_deref())?;
    #[cfg(target_os = "macos")]
    {
        let bytes = crate::macos::snapshot(&window, request.format)
            .await
            .map_err(|message| {
                Failure::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "understudy/capture-failed",
                    message,
                )
            })?;
        let content_type = match request.format {
            ImageFormat::Png => "image/png",
            ImageFormat::Jpeg => "image/jpeg",
        };
        Ok(([(header::CONTENT_TYPE, content_type)], Body::from(bytes)).into_response())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, request.format, Body::empty());
        Err(Failure::new(
            StatusCode::NOT_IMPLEMENTED,
            "understudy/unsupported",
            "Screenshots are implemented for macOS only.",
        ))
    }
}

#[derive(Deserialize)]
struct Size {
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
struct WindowRequest {
    window: Option<String>,
    size: Option<Size>,
}

fn window_geometry<R: Runtime>(
    server: &Server<R>,
    request: WindowRequest,
) -> Result<Response, Failure> {
    let window = window(server, request.window.as_deref())?;
    let failed = |error: tauri::Error| {
        Failure::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "understudy/window-failed",
            error.to_string(),
        )
    };
    if let Some(size) = request.size {
        if !(size.width >= 1.0 && size.height >= 1.0) {
            return Err(Failure::new(
                StatusCode::BAD_REQUEST,
                "understudy/invalid-request",
                "The size must be at least 1 x 1.",
            ));
        }
        window
            .set_size(tauri::LogicalSize::new(size.width, size.height))
            .map_err(failed)?;
    }
    let scale = window.scale_factor().map_err(failed)?;
    let inner = window
        .inner_size()
        .map_err(failed)?
        .to_logical::<f64>(scale);
    let position = window
        .outer_position()
        .map_err(failed)?
        .to_logical::<f64>(scale);
    Ok(Json(json!({
        "label": window.label(),
        "x": position.x,
        "y": position.y,
        "width": inner.width,
        "height": inner.height,
        "scaleFactor": scale,
        "visible": window.is_visible().map_err(failed)?,
        "focused": window.is_focused().map_err(failed)?,
    }))
    .into_response())
}

/// Runs the app's quit hook once the answer is on its way.
fn quit<R: Runtime>(app: AppHandle<R>, on_quit: QuitHook<R>) {
    tauri::async_runtime::spawn(async move {
        // Let the 202 reach the client before the process winds down.
        tokio::time::sleep(Duration::from_millis(20)).await;
        on_quit(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(header::HeaderName, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.insert(name.clone(), value.parse().unwrap());
        }
        map
    }

    #[test]
    fn only_direct_loopback_requests_pass() {
        assert!(is_direct_loopback(
            &headers(&[(header::HOST, "127.0.0.1:4000")]),
            4000
        ));
        assert!(is_direct_loopback(
            &headers(&[(header::HOST, "localhost:4000")]),
            4000
        ));
        assert!(!is_direct_loopback(
            &headers(&[(header::HOST, "evil.test:4000")]),
            4000
        ));
        assert!(!is_direct_loopback(
            &headers(&[
                (header::HOST, "127.0.0.1:4000"),
                (header::ORIGIN, "http://x")
            ]),
            4000
        ));
    }

    #[test]
    fn the_bearer_token_must_match() {
        let token = new_token();
        assert_eq!(token.len(), 64);
        let hash: [u8; 32] = Sha256::digest(token.as_bytes()).into();
        let bearer = format!("Bearer {token}");
        assert!(bearer_matches(
            &headers(&[(header::AUTHORIZATION, &bearer)]),
            &hash
        ));
        let wrong = format!("Bearer {}", new_token());
        assert!(!bearer_matches(
            &headers(&[(header::AUTHORIZATION, &wrong)]),
            &hash
        ));
        assert!(!bearer_matches(&headers(&[]), &hash));
    }
}

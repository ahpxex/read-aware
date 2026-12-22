//! What crosses the bridge between a local HTTP client and the page, without
//! a listener: a test must not take the port of an app that is running.
use super::*;
use crate::test_shell::Shell;
use std::sync::mpsc;
use tauri::test::MockRuntime;
use tauri::Listener;

const PORT: u16 = 19280;

fn session() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// The API as it runs once started, and the requests its page receives.
struct Running {
    bridge: Arc<Bridge<MockRuntime>>,
    token: String,
    session: String,
    received: mpsc::Receiver<Value>,
}

impl Running {
    fn start(shell: &Shell) -> Self {
        let (token, session) = (new_token(), session());
        let bridge = Arc::new(Bridge {
            app: shell.app().clone(),
            port: PORT,
            token_hash: Sha256::digest(token.as_bytes()).into(),
            active: AtomicBool::new(true),
            requests: Mutex::new(Requests {
                session: session.clone(),
                pending: HashMap::new(),
            }),
            slots: Semaphore::new(8),
        });
        let state = shell.app().state::<LocalApi<MockRuntime>>();
        tauri::async_runtime::block_on(state.0.lock()).server = Some(Server {
            task: tauri::async_runtime::spawn(std::future::pending()),
            bridge: bridge.clone(),
        });
        let (sender, received) = mpsc::channel();
        let page = shell.app().get_webview_window("main").unwrap();
        page.listen("local-api-request", move |event| {
            let _ = sender.send(serde_json::from_str(event.payload()).unwrap());
        });
        Self {
            bridge,
            token,
            session,
            received,
        }
    }

    /// A request sent and not yet answered.
    fn send(&self, uri: &str, token: &str) -> tauri::async_runtime::JoinHandle<(u16, Value)> {
        let request = Request::builder()
            .uri(uri)
            .header("host", format!("127.0.0.1:{PORT}"))
            .header("authorization", format!("Bearer {token}"))
            .body(axum::body::Body::empty())
            .unwrap();
        let bridge = self.bridge.clone();
        tauri::async_runtime::spawn(async move {
            let response = handle(State(bridge), request).await;
            let status = response.status().as_u16();
            let body = axum::body::to_bytes(response.into_body(), usize::MAX);
            (
                status,
                serde_json::from_slice(&body.await.unwrap()).unwrap(),
            )
        })
    }

    fn get(&self, uri: &str) -> tauri::async_runtime::JoinHandle<(u16, Value)> {
        self.send(uri, &self.token)
    }

    /// The request as the page got it.
    fn next(&self) -> Value {
        self.received.recv_timeout(Duration::from_secs(20)).unwrap()
    }

    fn answer(&self, shell: &Shell, session: &str, id: &Value, body: Value) {
        shell
            .call(
                "local_api_complete",
                json!({ "session": session, "id": id, "reply": { "status": 200, "body": body } }),
            )
            .unwrap();
    }
}

fn wait(task: tauri::async_runtime::JoinHandle<(u16, Value)>) -> (u16, Value) {
    tauri::async_runtime::block_on(task).unwrap()
}

fn code((status, body): (u16, Value)) -> (u16, String) {
    let code = body["error"]["code"].as_str().unwrap_or_default();
    (status, code.to_owned())
}

#[test]
fn a_request_is_answered_only_by_the_page_it_was_given_to() {
    let shell = Shell::new();
    let api = Running::start(&shell);
    let pending = api.get("/v1/books?limit=2");
    let request = api.next();
    assert_eq!(request["path"], "/v1/books");
    assert_eq!(request["query"], "limit=2");
    assert_eq!(request["session"], json!(api.session));
    // A page of an earlier session, or one answering something else.
    api.answer(&shell, &session(), &request["id"], json!("stale"));
    api.answer(&shell, &api.session, &json!("another"), json!("stray"));
    api.answer(&shell, &api.session, &request["id"], json!(["a book"]));
    assert_eq!(wait(pending), (200, json!(["a book"])));

    // One that does not hold the token never reaches the page.
    let refused = wait(api.send("/v1/books", &new_token()));
    assert_eq!(code(refused), (401, "local-api/unauthorized".into()));
    assert!(api.received.try_recv().is_err());
}

#[test]
fn a_reloaded_page_or_a_stopped_api_ends_what_was_waiting() {
    let shell = Shell::new();
    let api = Running::start(&shell);
    let unavailable = (503, "local-api/unavailable".to_owned());
    let pending = api.get("/v1/books");
    let asked = api.next();
    let next = session();
    shell
        .call("local_api_attach", json!({ "session": next }))
        .unwrap();
    assert_eq!(code(wait(pending)), unavailable);
    // The new page serves the next request; the old one's answers are over.
    let pending = api.get("/v1/books");
    let request = api.next();
    assert_eq!(request["session"], json!(next));
    api.answer(&shell, &api.session, &asked["id"], json!("late"));
    api.answer(&shell, &next, &request["id"], json!([]));
    assert_eq!(wait(pending).0, 200);

    let pending = api.get("/v1/books");
    api.next();
    let state = shell.app().state::<LocalApi<MockRuntime>>();
    tauri::async_runtime::block_on(async { stop(&mut *state.0.lock().await).await });
    assert_eq!(code(wait(pending)), unavailable);
    assert_eq!(code(wait(api.get("/v1/books"))), unavailable);
}

#[test]
fn too_many_requests_and_too_large_answers_are_refused_and_leave_room_after() {
    let shell = Shell::new();
    let api = Running::start(&shell);
    let waiting: Vec<_> = (0..8).map(|_| api.get("/v1/books")).collect();
    let ids: Vec<Value> = (0..8).map(|_| api.next()["id"].clone()).collect();
    assert_eq!(
        code(wait(api.get("/v1/books"))),
        (429, "local-api/busy".into())
    );
    let large = json!("a".repeat(MAX_RESPONSE));
    for id in &ids {
        api.answer(&shell, &api.session, id, large.clone());
    }
    for pending in waiting {
        assert_eq!(code(wait(pending)), (413, "local-api/too-large".into()));
    }
    assert_eq!(api.bridge.requests.lock().unwrap().pending.len(), 0);
    let pending = api.get("/v1/books");
    // Two quotes and the text: exactly the most an answer may be.
    let id = api.next()["id"].clone();
    let largest = json!("a".repeat(MAX_RESPONSE - 2));
    api.answer(&shell, &api.session, &id, largest);
    assert_eq!(wait(pending).0, 200);
}

#[test]
fn the_token_is_made_once_kept_and_shown_only_while_the_api_is_on() {
    let shell = Shell::new();
    let status = shell.call("local_api_status", json!({})).unwrap();
    assert_eq!(status["enabled"], false);
    assert_eq!(status["running"], false);
    let stored = || {
        let value = shell.call("secret_get", json!({ "key": SECRET })).unwrap();
        value
            .as_str()
            .map(|text| serde_json::from_str::<Value>(text).unwrap())
    };
    // No page to answer with yet: it neither starts nor stays on.
    assert_eq!(
        shell.refused("local_api_set_enabled", json!({ "enabled": true })),
        "local-api/unavailable"
    );
    assert_eq!(stored(), None);
    assert_eq!(
        shell.refused("local_api_attach", json!({ "session": "not a session" })),
        "local-api/invalid-input"
    );

    shell
        .call("local_api_set_enabled", json!({ "enabled": false }))
        .unwrap();
    let first = stored().unwrap();
    assert_eq!(first["token"].as_str().unwrap().len(), 64);
    shell
        .call("local_api_set_enabled", json!({ "enabled": false }))
        .unwrap();
    assert_eq!(stored().unwrap(), first, "switching it never changes it");
    shell.call("local_api_rotate_token", json!({})).unwrap();
    assert_ne!(stored().unwrap()["token"], first["token"]);
    assert_eq!(
        shell.refused("local_api_token", json!({})),
        "local-api/unavailable"
    );
}

#[test]
fn an_api_left_on_is_still_on_with_its_token_at_the_next_start() {
    let shell = Shell::new();
    let token = "0a".repeat(32);
    let kept = json!({ "enabled": true, "token": token }).to_string();
    shell
        .call("secret_set", json!({ "key": SECRET, "value": kept }))
        .unwrap();
    assert_eq!(
        shell.call("local_api_status", json!({})).unwrap(),
        json!({
            "enabled": true,
            // Nothing answers before the page says it is there.
            "running": false,
            // The address users wrote into their scripts.
            "baseUrl": "http://127.0.0.1:19280",
            "errorCode": null,
        })
    );
    assert_eq!(
        shell.call("local_api_token", json!({})).unwrap(),
        json!(token)
    );
}

#[test]
fn damaged_credentials_turn_the_api_off_rather_than_open_it() {
    for stored in [
        json!({ "enabled": true, "token": "" }),
        json!({ "enabled": true, "token": "short" }),
        json!({ "enabled": false, "token": "g".repeat(64) }),
    ] {
        let shell = Shell::new();
        shell
            .call(
                "secret_set",
                json!({ "key": SECRET, "value": stored.to_string() }),
            )
            .unwrap();
        for (command, args) in [
            ("local_api_status", json!({})),
            ("local_api_token", json!({})),
            ("local_api_attach", json!({ "session": session() })),
            ("local_api_set_enabled", json!({ "enabled": true })),
        ] {
            assert_eq!(
                shell.refused(command, args),
                "secrets/unavailable",
                "{command} {stored}"
            );
        }
    }
}

#[test]
fn only_the_main_window_controls_the_api() {
    let shell = Shell::new();
    let other = tauri::WebviewWindowBuilder::new(shell.app(), "other", Default::default())
        .build()
        .unwrap();
    assert_eq!(main_window(&other).unwrap_err().code, "local-api/forbidden");
    main_window(&shell.app().get_webview_window("main").unwrap()).unwrap();
}

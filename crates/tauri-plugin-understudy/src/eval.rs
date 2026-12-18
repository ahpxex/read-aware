//! Script evaluation with awaited results. The webview's evaluation callback
//! returns only a synchronous value and drops exceptions, so the expression
//! runs as a job: a first evaluation starts it and records its outcome in the
//! page, and short follow-up evaluations collect that outcome. No IPC command
//! or capability is involved, so nothing is granted to page scripts.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::{Runtime, WebviewWindow};
use tokio::sync::oneshot;
use tokio::time::Instant;

static NEXT_JOB: AtomicU64 = AtomicU64::new(1);

/// Longest pause between two collections of a pending job.
const MAX_POLL_INTERVAL: Duration = Duration::from_millis(8);

#[derive(Debug)]
pub enum EvalError {
    /// The expression threw or its promise rejected.
    Script(String),
    /// The page was replaced (navigation or reload) before the job settled.
    Navigated,
    /// The job did not settle within the deadline.
    Timeout,
    /// The webview did not answer, e.g. while a page is still being created.
    Unavailable(String),
}

#[derive(Deserialize)]
struct Job {
    /// 0 pending, 1 fulfilled, 2 rejected, 3 unknown to this page.
    s: u8,
    v: Option<String>,
    e: Option<String>,
}

/// Evaluates `expression` (a JavaScript expression, possibly a promise) in the
/// main frame and returns its JSON value. `undefined` becomes `null`.
pub async fn evaluate<R: Runtime>(
    window: &WebviewWindow<R>,
    expression: &str,
    timeout: Duration,
) -> Result<serde_json::Value, EvalError> {
    let deadline = Instant::now() + timeout;
    let id = NEXT_JOB.fetch_add(1, Ordering::Relaxed);
    let started = call(window, start_script(id, expression), deadline).await?;
    if started != 1 {
        return Err(EvalError::Unavailable(format!(
            "the page did not start the script (answered {started})"
        )));
    }
    let mut interval = Duration::ZERO;
    loop {
        let answer = match call(window, collect_script(id), deadline).await {
            Ok(answer) => answer,
            Err(EvalError::Timeout) => {
                forget(window, id);
                return Err(EvalError::Timeout);
            }
            Err(error) => return Err(error),
        };
        let job: Job = answer
            .as_str()
            .and_then(|text| serde_json::from_str(text).ok())
            .ok_or_else(|| EvalError::Unavailable(format!("unexpected job state {answer}")))?;
        match job.s {
            0 => {}
            1 => {
                let value = job.v.unwrap_or_else(|| "null".into());
                return serde_json::from_str(&value)
                    .map_err(|error| EvalError::Script(format!("unreadable result: {error}")));
            }
            2 => return Err(EvalError::Script(job.e.unwrap_or_default())),
            _ => return Err(EvalError::Navigated),
        }
        if Instant::now() + interval >= deadline {
            forget(window, id);
            return Err(EvalError::Timeout);
        }
        tokio::time::sleep(interval).await;
        interval = (interval * 2)
            .max(Duration::from_millis(1))
            .min(MAX_POLL_INTERVAL);
    }
}

/// One synchronous evaluation through the webview's callback.
async fn call<R: Runtime>(
    window: &WebviewWindow<R>,
    script: String,
    deadline: Instant,
) -> Result<serde_json::Value, EvalError> {
    let (sender, receiver) = oneshot::channel::<String>();
    let sender = Arc::new(Mutex::new(Some(sender)));
    window
        .eval_with_callback(script, move |result| {
            let sender = sender
                .lock()
                .unwrap_or_else(|poison| poison.into_inner())
                .take();
            if let Some(sender) = sender {
                let _ = sender.send(result);
            }
        })
        .map_err(|error| EvalError::Unavailable(error.to_string()))?;
    let result = tokio::time::timeout_at(deadline, receiver)
        .await
        .map_err(|_| EvalError::Timeout)?
        .map_err(|_| EvalError::Unavailable("the webview dropped the evaluation".into()))?;
    // Our scripts always return a value; an empty answer means the webview
    // could not run them.
    serde_json::from_str(&result)
        .map_err(|_| EvalError::Unavailable("the webview returned no result".into()))
}

/// Drops a job that will not be collected, so the page does not keep its result.
fn forget<R: Runtime>(window: &WebviewWindow<R>, id: u64) {
    let script = format!("window.__understudyJobs?.delete({id}), 1");
    if let Err(error) = window.eval(script) {
        log::debug!("understudy: could not drop job {id}: {error}");
    }
}

fn start_script(id: u64, expression: &str) -> String {
    // The expression runs inside `then` so that a synchronous throw rejects
    // like an asynchronous one, and serialization failures are reported too.
    // WebKit's `stack` omits the message, so errors report both; rejections
    // that are not errors (an IPC `CommandError`) arrive as JSON.
    format!(
        "(() => {{\n\
         const jobs = (window.__understudyJobs ??= new Map());\n\
         const describe = (error) => {{\n\
         if (error && typeof error.message === 'string' && typeof error.stack === 'string') {{\n\
         const head = String(error);\n\
         return error.stack.startsWith(head) ? error.stack : head + '\\n' + error.stack;\n\
         }}\n\
         if (typeof error === 'string') return error;\n\
         try {{ return JSON.stringify(error); }} catch {{ return String(error); }}\n\
         }};\n\
         jobs.set({id}, {{ s: 0 }});\n\
         Promise.resolve()\n\
         .then(() => (\n{expression}\n))\n\
         .then((value) => JSON.stringify(value === undefined ? null : value))\n\
         .then(\n\
         (v) => {{ if (jobs.has({id})) jobs.set({id}, {{ s: 1, v }}); }},\n\
         (error) => {{ if (jobs.has({id})) jobs.set({id}, {{ s: 2, e: describe(error) }}); }},\n\
         );\n\
         return 1;\n\
         }})()"
    )
}

fn collect_script(id: u64) -> String {
    format!(
        "(() => {{ const jobs = window.__understudyJobs; const job = jobs && jobs.get({id}); \
         if (!job) return '{{\"s\":3}}'; if (job.s) jobs.delete({id}); return JSON.stringify(job); }})()"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_states_decode() {
        let job: Job = serde_json::from_str(r#"{"s":1,"v":"[1,2]"}"#).unwrap();
        assert_eq!((job.s, job.v.as_deref()), (1, Some("[1,2]")));
        let job: Job = serde_json::from_str(r#"{"s":2,"e":"boom"}"#).unwrap();
        assert_eq!((job.s, job.e.as_deref()), (2, Some("boom")));
        let job: Job = serde_json::from_str(r#"{"s":3}"#).unwrap();
        assert_eq!(job.s, 3);
    }

    #[test]
    fn scripts_embed_the_job_and_expression() {
        let start = start_script(7, "document.title");
        assert!(start.contains("jobs.set(7, { s: 0 })"));
        assert!(start.contains("\ndocument.title\n"));
        assert!(collect_script(7).contains("jobs.get(7)"));
    }
}

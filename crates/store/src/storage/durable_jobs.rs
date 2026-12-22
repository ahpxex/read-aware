//! Host-owned immutable plans and revision-checked checkpoints. No plugin/Agent
//! receives this raw state interface; public ports authorize the whole plan.
use super::*;
use rusqlite::OptionalExtension;
use schemars::JsonSchema;

fn invalid(message: &str) -> CommandError {
    CommandError::new("jobs/invalid-plan", message)
}
fn identity(owner: &str, id: &str) -> Result<(), CommandError> {
    if owner.is_empty() || owner.len() > 512 || id.is_empty() || id.len() > 128 {
        return Err(invalid("Invalid job identity"));
    }
    Ok(())
}
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DurableJobRecord {
    owner: String,
    id: String,
    plan: Value,
    state: Value,
    revision: String,
    created_at: String,
    updated_at: String,
}
pub fn durable_job_get_inner(
    conn: &Connection,
    owner: &str,
    id: &str,
) -> Result<Option<DurableJobRecord>, CommandError> {
    identity(owner, id)?;
    let row: Option<(String,String,String,String,String)> = conn.query_row(
        "SELECT plan_json,state_json,revision,created_at,updated_at FROM durable_jobs WHERE owner=?1 AND id=?2",
        params![owner,id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)),
    ).optional()?;
    row.map(|(plan, state, revision, created_at, updated_at)| {
        Ok(DurableJobRecord {
            owner: owner.into(),
            id: id.into(),
            plan: serde_json::from_str(&plan)?,
            state: serde_json::from_str(&state)?,
            revision,
            created_at,
            updated_at,
        })
    })
    .transpose()
}

pub fn validate_source(source: &Value) -> Result<(), CommandError> {
    let text = |value: &Value, max: usize| {
        value.as_str().is_some_and(|s| {
            !s.is_empty() && s.encode_utf16().count() <= max && !s.chars().any(char::is_control)
        })
    };
    let object = source
        .as_object()
        .ok_or_else(|| invalid("Invalid job source"))?;
    let paths = source["paths"]
        .as_array()
        .ok_or_else(|| invalid("Invalid job source paths"))?;
    if object
        .keys()
        .any(|key| !["version", "root", "paths"].contains(&key.as_str()))
        || source["version"] != 1
        || !text(&source["root"], 128)
        || paths.is_empty()
        || paths.len() > 32
        || source.to_string().len() > 1024 * 1024
    {
        return Err(invalid("Invalid job source"));
    }
    let mut roots = std::collections::HashSet::new();
    for path in paths {
        let object = path
            .as_object()
            .ok_or_else(|| invalid("Invalid job source branch"))?;
        let steps = path["steps"]
            .as_array()
            .ok_or_else(|| invalid("Invalid job source steps"))?;
        let root = path["root"]
            .as_str()
            .filter(|_| text(&path["root"], 128))
            .ok_or_else(|| invalid("Invalid job source branch"))?;
        if object
            .keys()
            .any(|key| !["root", "steps"].contains(&key.as_str()))
            || !roots.insert(root)
            || steps.len() > 32
            || steps.iter().any(|step| !text(step, 512))
        {
            return Err(invalid("Invalid job source branch"));
        }
    }
    Ok(())
}
pub fn durable_job_create_with_source_inner(
    conn: &mut Connection,
    owner: &str,
    id: &str,
    plan: Value,
    source: Option<Value>,
) -> Result<DurableJobRecord, CommandError> {
    identity(owner, id)?;
    if let Some(value) = &source {
        validate_source(value)?;
    }
    let steps = plan
        .get("steps")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("Missing job steps"))?;
    if steps.is_empty()
        || steps.len() > 32
        || plan
            .get("title")
            .and_then(Value::as_str)
            .is_none_or(|title| title.is_empty() || title.len() > 640)
    {
        return Err(invalid("Invalid job plan"));
    }
    let json = plan.to_string();
    if json.len() > 1024 * 1024 {
        return Err(invalid("Job plan exceeds 1 MiB"));
    }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if let Some(previous) = durable_job_get_inner(&tx, owner, id)? {
        if previous.plan != plan || previous.state.get("source") != source.as_ref() {
            return Err(invalid("Job identity was used for another plan or source"));
        }
        return Ok(previous);
    }
    let (count, bytes): (i64,i64) = tx.query_row("SELECT count(*),COALESCE(sum(length(plan_json)+length(state_json)),0) FROM durable_jobs WHERE owner=?1", [owner], |row| Ok((row.get(0)?,row.get(1)?)))?;
    let mut initial = serde_json::json!({"status":"queued","nextStep":0,"attempt":null,"results":[],"errorCode":null});
    if let Some(value) = source {
        initial["source"] = value;
    }
    let state_json = initial.to_string();
    if count >= 256 || bytes + json.len() as i64 + state_json.len() as i64 > 64 * 1024 * 1024 {
        return Err(CommandError::new(
            "jobs/quota-exceeded",
            "Job storage is full",
        ));
    }
    tx.execute("INSERT INTO durable_jobs(owner,id,plan_json,state_json,revision,created_at,updated_at)
        VALUES (?1,?2,?3,?4,lower(hex(randomblob(16))),strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        params![owner,id,json,state_json])?;
    let record = durable_job_get_inner(&tx, owner, id)?
        .ok_or_else(|| invalid("Job creation lost its row"))?;
    tx.commit()?;
    Ok(record)
}

pub fn durable_job_checkpoint_inner(
    conn: &mut Connection,
    owner: &str,
    id: &str,
    expected: &str,
    state: Value,
) -> Result<DurableJobRecord, CommandError> {
    identity(owner, id)?;
    let json = state.to_string();
    if json.len() > 4 * 1024 * 1024 {
        return Err(invalid("Job checkpoint exceeds 4 MiB"));
    }
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let before = durable_job_get_inner(&tx, owner, id)?
        .ok_or_else(|| CommandError::new("jobs/not-found", "Job not found"))?;
    if before.revision != expected {
        return Err(CommandError::new("jobs/conflict", "Job checkpoint changed"));
    }
    if state.get("source") != before.state.get("source") {
        return Err(invalid("Job source is immutable"));
    }
    let count = before.plan["steps"]
        .as_array()
        .ok_or_else(|| invalid("Stored job plan has no steps"))?
        .len();
    let next = state
        .get("nextStep")
        .and_then(Value::as_u64)
        .ok_or_else(|| invalid("Missing next step"))? as usize;
    let previous = before.state["nextStep"].as_u64().unwrap_or(0) as usize;
    let results = state
        .get("results")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("Missing step receipts"))?;
    let status = state
        .get("status")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("Missing job status"))?;
    if next < previous
        || next > previous + 1
        || next > count
        || results.len() != next
        || results.get(..previous)
            != before.state["results"]
                .as_array()
                .map(|items| items.as_slice())
        || ![
            "queued",
            "running",
            "paused",
            "needs-attention",
            "completed",
            "failed",
            "cancelled",
        ]
        .contains(&status)
        || (status == "completed" && next != count)
        || ["completed", "cancelled"].contains(&before.state["status"].as_str().unwrap_or(""))
    {
        return Err(invalid("Invalid job checkpoint transition"));
    }
    let action = state.get("requestedAction").unwrap_or(&Value::Null);
    if !action.is_null() && !matches!(action.as_str(), Some("pause" | "cancel")) {
        return Err(invalid("Invalid job control request"));
    }
    if before.state["requestedAction"] == "cancel" && action != "cancel" {
        return Err(invalid("Cancellation cannot be cleared"));
    }
    let attempt = state
        .get("attempt")
        .ok_or_else(|| invalid("Missing attempt"))?;
    if !attempt.is_null()
        && (next >= count
            || attempt["stepIndex"].as_u64() != Some(next as u64)
            || attempt["dispatchId"]
                .as_str()
                .is_none_or(|id| id.is_empty() || id.len() > 128)
            || !matches!(
                attempt["phase"].as_str(),
                Some("prepared" | "dispatching" | "unknown" | "settled")
            ))
    {
        return Err(invalid("Invalid dispatch checkpoint"));
    }
    if status == "cancelled"
        && !attempt.is_null()
        && !matches!(attempt["phase"].as_str(), Some("prepared" | "settled"))
    {
        return Err(invalid("Unknown dispatch cannot be marked cancelled"));
    }
    if next > previous
        && (!attempt.is_null()
            || before.state["attempt"].is_null()
            || before.state["attempt"]["phase"] == "prepared")
    {
        return Err(invalid("Completion requires a dispatched attempt"));
    }
    for (index, result) in results.iter().enumerate() {
        if result["stepId"] != before.plan["steps"][index]["id"] || result.get("receipt").is_none()
        {
            return Err(invalid("Receipt does not match plan step"));
        }
    }
    let used: i64 = tx.query_row("SELECT COALESCE(sum(length(plan_json)+length(state_json)),0) FROM durable_jobs WHERE owner=?1 AND id<>?2", params![owner,id], |row| row.get(0))?;
    if used + json.len() as i64 + before.plan.to_string().len() as i64 > 64 * 1024 * 1024 {
        return Err(CommandError::new(
            "jobs/quota-exceeded",
            "Job storage is full",
        ));
    }
    tx.execute("UPDATE durable_jobs SET state_json=?3,revision=lower(hex(randomblob(16))),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE owner=?1 AND id=?2", params![owner,id,json])?;
    let record =
        durable_job_get_inner(&tx, owner, id)?.ok_or_else(|| invalid("Checkpoint lost its row"))?;
    tx.commit()?;
    Ok(record)
}

/// One page of an owner's jobs, newest first.
pub fn durable_job_list_inner(
    conn: &mut Connection,
    owner: &str,
    offset: usize,
    limit: usize,
) -> Result<Vec<DurableJobRecord>, CommandError> {
    identity(owner, "list")?;
    if limit == 0 || limit > 50 || offset > 256 {
        return Err(invalid("Invalid job page"));
    }
    let tx = conn.transaction()?;
    let ids = {
        let mut stmt = tx.prepare("SELECT id FROM durable_jobs WHERE owner=?1 ORDER BY created_at DESC,id DESC LIMIT ?2 OFFSET ?3")?;
        let rows = stmt
            .query_map(params![owner, limit, offset], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };
    ids.iter()
        .map(|id| {
            durable_job_get_inner(&tx, owner, id)?.ok_or_else(|| invalid("Job page lost its row"))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn durable_job_checkpoints_survive_reopen_and_fence_stale_workers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("jobs.sqlite");
        let mut conn = Connection::open(&path).unwrap();
        apply_connection_pragmas(&conn).unwrap();
        register_sql_functions(&conn).unwrap();
        run_migrations(&mut conn).unwrap();
        let plan = serde_json::json!({"title":"Prepare","steps":[{"id":"text","kind":"library.text.prepare","bookId":"book"}]});
        let source = serde_json::json!({"version":1,"root":"root","paths":[{"root":"root","steps":["rule:plugin:sample:prepare"]}]});
        let first = durable_job_create_with_source_inner(
            &mut conn,
            "plugin:sample",
            "job",
            plan.clone(),
            Some(source.clone()),
        )
        .unwrap();
        let mut forged = first.state.clone();
        forged.as_object_mut().unwrap().remove("source");
        assert!(durable_job_checkpoint_inner(
            &mut conn,
            "plugin:sample",
            "job",
            &first.revision,
            forged
        )
        .is_err());
        let dispatch = serde_json::json!({"source":source,"status":"running","nextStep":0,"attempt":{"stepIndex":0,"dispatchId":"request","phase":"dispatching","data":{"taskId":"task"}},"results":[],"errorCode":null});
        let running = durable_job_checkpoint_inner(
            &mut conn,
            "plugin:sample",
            "job",
            &first.revision,
            dispatch.clone(),
        )
        .unwrap();
        drop(conn);
        let mut conn = Connection::open(&path).unwrap();
        apply_connection_pragmas(&conn).unwrap();
        register_sql_functions(&conn).unwrap();
        let reopened = durable_job_get_inner(&conn, "plugin:sample", "job")
            .unwrap()
            .unwrap();
        assert_eq!(reopened.state, dispatch);
        assert_eq!(reopened.plan, plan);
        assert!(durable_job_get_inner(&conn, "plugin:other", "job")
            .unwrap()
            .is_none());
        assert_eq!(
            durable_job_checkpoint_inner(
                &mut conn,
                "plugin:sample",
                "job",
                &first.revision,
                dispatch
            )
            .unwrap_err()
            .code,
            "jobs/conflict"
        );
        let completed = serde_json::json!({"source":source,"status":"completed","nextStep":1,"attempt":null,"results":[{"stepId":"text","receipt":{"taskId":"task"}}],"errorCode":null});
        let done = durable_job_checkpoint_inner(
            &mut conn,
            "plugin:sample",
            "job",
            &running.revision,
            completed.clone(),
        )
        .unwrap();
        assert_eq!(
            durable_job_create_with_source_inner(
                &mut conn,
                "plugin:sample",
                "job",
                plan,
                Some(source)
            )
            .unwrap()
            .revision,
            done.revision
        );
        assert!(durable_job_checkpoint_inner(
            &mut conn,
            "plugin:sample",
            "job",
            &done.revision,
            completed
        )
        .is_err());
    }

    fn db() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        apply_connection_pragmas(&conn).unwrap();
        register_sql_functions(&conn).unwrap();
        run_migrations(&mut conn).unwrap();
        conn
    }
    fn plan() -> Value {
        serde_json::json!({"title":"Prepare","steps":[{"id":"one"},{"id":"two"}]})
    }
    fn state(status: &str, attempt: Value, receipts: &[&str]) -> Value {
        let results: Vec<Value> = receipts
            .iter()
            .map(|id| serde_json::json!({"stepId":id,"receipt":{"of":id}}))
            .collect();
        serde_json::json!({
            "status":status,"nextStep":results.len(),"attempt":attempt,"results":results,"errorCode":null,
        })
    }
    fn attempt(step: usize, phase: &str) -> Value {
        serde_json::json!({"stepIndex":step,"dispatchId":"request","phase":phase})
    }

    /// Walks a two-step job to `path`'s last state, then tries `next`.
    fn after(path: &[Value], next: &Value) -> Result<DurableJobRecord, CommandError> {
        let mut conn = db();
        let mut record =
            durable_job_create_with_source_inner(&mut conn, "o", "j", plan(), None).unwrap();
        for state in path {
            record =
                durable_job_checkpoint_inner(&mut conn, "o", "j", &record.revision, state.clone())
                    .unwrap_or_else(|error| panic!("{state}: {error:?}"));
        }
        let result =
            durable_job_checkpoint_inner(&mut conn, "o", "j", &record.revision, next.clone());
        let stored = durable_job_get_inner(&conn, "o", "j").unwrap().unwrap();
        match &result {
            Ok(written) => assert_eq!((&written.state, &stored.state), (next, next)),
            Err(_) => assert_eq!(
                (&stored.state, &stored.revision),
                (&record.state, &record.revision)
            ),
        }
        result
    }

    #[test]
    fn a_job_moves_one_dispatched_step_at_a_time() {
        let null = || Value::Null;
        let running = state("running", attempt(0, "dispatching"), &[]);
        let one_done = state("running", null(), &["one"]);
        let second = state("running", attempt(1, "settled"), &["one"]);
        let done = state("completed", null(), &["one", "two"]);

        for status in [
            "queued",
            "running",
            "paused",
            "needs-attention",
            "failed",
            "cancelled",
        ] {
            after(&[], &state(status, null(), &[])).unwrap();
        }
        for phase in ["prepared", "dispatching", "unknown", "settled"] {
            after(&[], &state("running", attempt(0, phase), &[])).unwrap();
        }
        after(std::slice::from_ref(&running), &one_done).unwrap();
        after(&[running.clone(), one_done.clone(), second.clone()], &done).unwrap();
        // A failed job can run again; a cancelled or completed one is over.
        after(&[state("failed", null(), &[])], &running).unwrap();
        for end in [
            vec![
                running.clone(),
                one_done.clone(),
                second.clone(),
                done.clone(),
            ],
            vec![state("cancelled", null(), &[])],
        ] {
            let last = end.last().unwrap().clone();
            assert_eq!(after(&end, &last).unwrap_err().code, "jobs/invalid-plan");
        }

        let without = |key: &str| {
            let mut state = running.clone();
            state.as_object_mut().unwrap().remove(key);
            state
        };
        let with = |key: &str, value: Value| {
            let mut state = running.clone();
            state[key] = value;
            state
        };
        let attempted = |key: &str, value: Value| {
            let mut state = running.clone();
            state["attempt"][key] = value;
            state
        };
        let refused_from_new = [
            without("nextStep"),
            without("results"),
            without("status"),
            without("attempt"),
            with("status", "done".into()),
            with("status", "completed".into()),
            with("nextStep", 1.into()),
            with("nextStep", (-1).into()),
            with("results", serde_json::json!([{"stepId":"one","receipt":1}])),
            with("source", serde_json::json!({"version":1})),
            with("requestedAction", "stop".into()),
            with("requestedAction", 1.into()),
            // Nothing was dispatched, so nothing is finished.
            one_done.clone(),
            attempted("stepIndex", 1.into()),
            attempted("stepIndex", Value::Null),
            attempted("dispatchId", "".into()),
            attempted("dispatchId", "x".repeat(129).into()),
            attempted("dispatchId", Value::Null),
            attempted("phase", "sent".into()),
            attempted("phase", Value::Null),
            state("cancelled", attempt(0, "dispatching"), &[]),
            state("cancelled", attempt(0, "unknown"), &[]),
        ];
        for next in &refused_from_new {
            assert_eq!(
                after(&[], next).unwrap_err().code,
                "jobs/invalid-plan",
                "{next}"
            );
        }
        after(&[], &attempted("dispatchId", "x".repeat(128).into())).unwrap();
        after(&[], &state("cancelled", attempt(0, "prepared"), &[])).unwrap();
        after(&[], &state("cancelled", attempt(0, "settled"), &[])).unwrap();

        // Finishing the first step.
        let prepared = state("running", attempt(0, "prepared"), &[]);
        let mut unnamed = one_done.clone();
        unnamed["results"][0]
            .as_object_mut()
            .unwrap()
            .remove("receipt");
        for (from, next) in [
            (&prepared, &one_done),
            (
                &running,
                &state("running", attempt(1, "prepared"), &["one"]),
            ),
            (&running, &state("running", null(), &["two"])),
            (&running, &state("running", null(), &["one", "two"])),
            (&running, &unnamed),
        ] {
            let error = after(std::slice::from_ref(from), next).unwrap_err();
            assert_eq!(error.code, "jobs/invalid-plan", "{next}");
        }
        // A receipt once written stays, and no step comes after the last.
        let path = [running.clone(), one_done.clone(), second.clone()];
        let mut rewritten = done.clone();
        rewritten["results"][0]["receipt"] = "another".into();
        let mut past_the_end = state("running", attempt(2, "prepared"), &["one", "two"]);
        for next in [&rewritten, &running, &past_the_end] {
            assert_eq!(
                after(&path, next).unwrap_err().code,
                "jobs/invalid-plan",
                "{next}"
            );
        }
        past_the_end["attempt"] = Value::Null;
        let finished = [path.to_vec(), vec![past_the_end]].concat();
        let beyond = state("running", attempt(2, "prepared"), &["one", "two"]);
        assert_eq!(
            after(&finished, &beyond).unwrap_err().code,
            "jobs/invalid-plan"
        );
    }

    #[test]
    fn a_requested_cancellation_stays_and_a_requested_pause_can_be_taken_back() {
        let asking = |action: Value| {
            let mut state = state("running", attempt(0, "dispatching"), &[]);
            state["requestedAction"] = action;
            state
        };
        let [none, pause, cancel] = [Value::Null, "pause".into(), "cancel".into()].map(asking);
        after(std::slice::from_ref(&pause), &none).unwrap();
        after(std::slice::from_ref(&pause), &cancel).unwrap();
        after(std::slice::from_ref(&cancel), &cancel).unwrap();
        for next in [&none, &pause] {
            let error = after(std::slice::from_ref(&cancel), next).unwrap_err();
            assert_eq!(error.code, "jobs/invalid-plan", "{next}");
        }
    }

    #[test]
    fn plans_sources_identities_and_pages_have_limits() {
        let mut conn = db();
        let steps = |n: usize| -> Vec<Value> {
            (0..n)
                .map(|i| serde_json::json!({"id":i.to_string()}))
                .collect()
        };
        let mut create = |owner: &str, id: &str, plan: Value, source: Option<Value>| {
            durable_job_create_with_source_inner(&mut conn, owner, id, plan, source)
        };
        let titled = |title: Value| serde_json::json!({"title":title,"steps":steps(1)});
        for (owner, id, plan) in [
            ("", "j", plan()),
            ("o", "", plan()),
            (&*"o".repeat(513), "j", plan()),
            ("o", &*"j".repeat(129), plan()),
            ("o", "j", serde_json::json!({"title":"t"})),
            ("o", "j", serde_json::json!({"title":"t","steps":[]})),
            ("o", "j", serde_json::json!({"title":"t","steps":steps(33)})),
            ("o", "j", serde_json::json!({"steps":steps(1)})),
            ("o", "j", titled("".into())),
            ("o", "j", titled(1.into())),
            ("o", "j", titled("t".repeat(641).into())),
            (
                "o",
                "j",
                serde_json::json!({"title":"t","steps":[{"id":"x".repeat(1024 * 1024)}]}),
            ),
        ] {
            assert_eq!(
                create(owner, id, plan, None).unwrap_err().code,
                "jobs/invalid-plan"
            );
        }
        create(
            &"o".repeat(512),
            &"j".repeat(128),
            titled("t".repeat(640).into()),
            None,
        )
        .unwrap();
        create(
            "o",
            "most",
            serde_json::json!({"title":"t","steps":steps(32)}),
            None,
        )
        .unwrap();

        let path = |root: &str, steps: Value| serde_json::json!({"root":root,"steps":steps});
        let source = |paths: Value| serde_json::json!({"version":1,"root":"root","paths":paths});
        let whole = source(serde_json::json!([
            path("a", serde_json::json!(["s"])),
            path("b", serde_json::json!([]))
        ]));
        create("o", "sourced", plan(), Some(whole.clone())).unwrap();
        // The same identity is the same job, or an error: never a second plan.
        create("o", "sourced", plan(), Some(whole.clone())).unwrap();
        assert!(create("o", "sourced", plan(), None).is_err());
        assert!(create("o", "sourced", titled("t".into()), Some(whole.clone())).is_err());
        let branches = |n: usize| -> Value {
            (0..n)
                .map(|i| path(&i.to_string(), serde_json::json!([])))
                .collect::<Vec<_>>()
                .into()
        };
        let many_steps = |n: usize| source(serde_json::json!([path("a", vec!["s"; n].into())]));
        validate_source(&source(branches(32))).unwrap();
        validate_source(&many_steps(32)).unwrap();
        validate_source(&source(serde_json::json!([path(
            &"r".repeat(128),
            serde_json::json!(["s".repeat(512)])
        )])))
        .unwrap();
        let mut versioned = whole.clone();
        versioned["version"] = 2.into();
        let mut extended = whole.clone();
        extended["note"] = "x".into();
        let mut unrooted = whole.clone();
        unrooted["root"] = "".into();
        let mut branch_extended = whole.clone();
        branch_extended["paths"][0]["note"] = "x".into();
        for bad in [
            serde_json::json!("source"),
            serde_json::json!({"version":1,"root":"root"}),
            versioned,
            extended,
            unrooted,
            branch_extended,
            source(serde_json::json!([])),
            source(branches(33)),
            many_steps(33),
            source(serde_json::json!(["a"])),
            source(serde_json::json!([{"root":"a"}])),
            source(serde_json::json!([path("", serde_json::json!([]))])),
            source(serde_json::json!([
                path("a", serde_json::json!([])),
                path("a", serde_json::json!([]))
            ])),
            source(serde_json::json!([path(
                &"r".repeat(129),
                serde_json::json!([])
            )])),
            source(serde_json::json!([path("a\n", serde_json::json!([]))])),
            source(serde_json::json!([path("a", serde_json::json!([1]))])),
            source(serde_json::json!([path(
                "a",
                serde_json::json!(["s".repeat(513)])
            )])),
        ] {
            assert_eq!(
                validate_source(&bad).unwrap_err().code,
                "jobs/invalid-plan",
                "{bad}"
            );
        }

        for id in ["p1", "p2", "p3"] {
            create("pages", id, plan(), None).unwrap();
        }
        let ids = |conn: &mut Connection, offset, limit| -> Vec<String> {
            durable_job_list_inner(conn, "pages", offset, limit)
                .unwrap()
                .into_iter()
                .map(|job| job.id)
                .collect()
        };
        let all = ids(&mut conn, 0, 50);
        assert_eq!(all.len(), 3);
        assert_eq!(ids(&mut conn, 1, 1), all[1..2]);
        assert!(ids(&mut conn, 256, 50).is_empty());
        for (offset, limit) in [(0, 0), (0, 51), (257, 1)] {
            let error = durable_job_list_inner(&mut conn, "pages", offset, limit).unwrap_err();
            assert_eq!(error.code, "jobs/invalid-plan");
        }
        assert_eq!(
            durable_job_checkpoint_inner(&mut conn, "o", "none", "r", plan())
                .unwrap_err()
                .code,
            "jobs/not-found"
        );
    }

    #[test]
    fn an_owner_holds_256_jobs_and_64_mebibytes() {
        let mut conn = db();
        for n in 0..256 {
            durable_job_create_with_source_inner(&mut conn, "o", &n.to_string(), plan(), None)
                .unwrap();
        }
        let full = durable_job_create_with_source_inner(&mut conn, "o", "more", plan(), None);
        assert_eq!(full.unwrap_err().code, "jobs/quota-exceeded");
        durable_job_create_with_source_inner(&mut conn, "other", "one", plan(), None).unwrap();

        // Sixteen checkpoints of just under 4 MiB fill the space; one owner's
        // jobs never count against another's.
        let heavy = |bytes: usize| {
            let mut state = state("running", Value::Null, &[]);
            state["note"] = "x".repeat(bytes).into();
            state
        };
        let checkpoint = |conn: &mut Connection, owner: &str, id: &str, bytes: usize| {
            let revision = durable_job_get_inner(conn, owner, id)
                .unwrap()
                .unwrap()
                .revision;
            durable_job_checkpoint_inner(conn, owner, id, &revision, heavy(bytes))
        };
        const MIB: usize = 1024 * 1024;
        assert_eq!(
            checkpoint(&mut conn, "o", "0", 4 * MIB).unwrap_err().code,
            "jobs/invalid-plan"
        );
        for n in 0..16 {
            checkpoint(&mut conn, "o", &n.to_string(), 4 * MIB - 8 * 1024).unwrap();
        }
        assert_eq!(
            checkpoint(&mut conn, "o", "16", 4 * MIB - 8 * 1024)
                .unwrap_err()
                .code,
            "jobs/quota-exceeded"
        );
        // Rewriting one of them is not growth.
        checkpoint(&mut conn, "o", "3", 4 * MIB - 8 * 1024).unwrap();
        checkpoint(&mut conn, "other", "one", 4 * MIB - 8 * 1024).unwrap();
        conn.execute(
            "DELETE FROM durable_jobs WHERE owner='o' AND CAST(id AS INTEGER)>100",
            [],
        )
        .unwrap();
        let mut large = plan();
        large["note"] = "x".repeat(MIB - 1024).into();
        let error = durable_job_create_with_source_inner(&mut conn, "o", "large", large, None);
        assert_eq!(error.unwrap_err().code, "jobs/quota-exceeded");
    }

    #[test]
    fn a_plan_a_source_and_a_checkpoint_may_be_exactly_their_limit() {
        const MIB: usize = 1024 * 1024;
        // Pads `value`'s "note" until it is `bytes` long as JSON.
        let padded = |mut value: Value, bytes: usize| {
            value["note"] = "".into();
            value["note"] = "x".repeat(bytes - value.to_string().len()).into();
            value
        };
        let mut conn = db();
        let mut create =
            |id: &str, plan| durable_job_create_with_source_inner(&mut conn, "o", id, plan, None);
        assert_eq!(
            create("over", padded(plan(), MIB + 1)).unwrap_err().code,
            "jobs/invalid-plan"
        );
        let job = create("whole", padded(plan(), MIB)).unwrap();
        let mut checkpoint = |revision: &str, bytes| {
            let state = padded(state("running", Value::Null, &[]), bytes);
            durable_job_checkpoint_inner(&mut conn, "o", "whole", revision, state)
        };
        assert_eq!(
            checkpoint(&job.revision, 4 * MIB + 1).unwrap_err().code,
            "jobs/invalid-plan"
        );
        checkpoint(&job.revision, 4 * MIB).unwrap();

        // Within its other limits a source is only this long when its text is
        // escaped: a quotation mark is two bytes of JSON.
        let source = |plain: usize| {
            let paths: Vec<Value> = (0..32)
                .map(|branch| {
                    let steps: Vec<String> = (0..32)
                        .map(|step| {
                            let before = (branch * 32 + step) * 512;
                            let plain = plain.saturating_sub(before).min(512);
                            "x".repeat(plain) + &"\"".repeat(512 - plain)
                        })
                        .collect();
                    serde_json::json!({"root":branch.to_string(),"steps":steps})
                })
                .collect();
            serde_json::json!({"version":1,"root":"root","paths":paths})
        };
        let excess = source(0).to_string().len() - MIB;
        assert_eq!(source(excess).to_string().len(), MIB);
        validate_source(&source(excess)).unwrap();
        assert_eq!(
            validate_source(&source(excess - 1)).unwrap_err().code,
            "jobs/invalid-plan"
        );
    }

    #[test]
    fn an_owners_space_is_counted_to_the_byte() {
        const SPACE: usize = 64 * 1024 * 1024;
        let mut conn = db();
        let queued = durable_job_create_with_source_inner(&mut conn, "o", "a", plan(), None)
            .unwrap()
            .state;
        durable_job_create_with_source_inner(&mut conn, "o", "rest", plan(), None).unwrap();
        let plan_bytes = plan().to_string().len();
        let job_bytes = plan_bytes + queued.to_string().len();
        // Leaves `free` bytes beside the job "a".
        let leave = |conn: &Connection, free: usize| {
            let rest = "x".repeat(SPACE - free - job_bytes - plan_bytes);
            conn.execute(
                "UPDATE durable_jobs SET state_json=?1 WHERE owner='o' AND id='rest'",
                [rest],
            )
            .unwrap();
        };

        leave(&conn, job_bytes - 1);
        let refused = durable_job_create_with_source_inner(&mut conn, "o", "b", plan(), None);
        assert_eq!(refused.unwrap_err().code, "jobs/quota-exceeded");
        leave(&conn, job_bytes);
        durable_job_create_with_source_inner(&mut conn, "o", "b", plan(), None).unwrap();
        conn.execute("DELETE FROM durable_jobs WHERE id='b'", [])
            .unwrap();

        // A checkpoint may grow the job by what is left, and no further.
        leave(&conn, 100);
        let grown = |by: usize| {
            let mut state = queued.clone();
            state["note"] = "".into();
            let bytes = queued.to_string().len() + by;
            state["note"] = "x".repeat(bytes - state.to_string().len()).into();
            state
        };
        let revision = durable_job_get_inner(&conn, "o", "a")
            .unwrap()
            .unwrap()
            .revision;
        let refused = durable_job_checkpoint_inner(&mut conn, "o", "a", &revision, grown(101));
        assert_eq!(refused.unwrap_err().code, "jobs/quota-exceeded");
        durable_job_checkpoint_inner(&mut conn, "o", "a", &revision, grown(100)).unwrap();
    }
}

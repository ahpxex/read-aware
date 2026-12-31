//! Schema: the ordered migrations, the connection PRAGMA baseline, and the
//! custom SQL functions the FTS triggers call.
//!
//! Split out of `storage/mod.rs`. The migration list alone is several hundred
//! lines and changes for entirely different reasons than the query code that
//! used to sit beside it.
use super::*;
use crate::error::CommandError;

/// Ordered schema migrations. Each `(version, name, sql)` is applied once, in
/// version order, inside a transaction, and recorded in `schema_migrations`.
///
/// Rules: never edit an already-shipped migration's SQL (users have applied it);
/// evolve the schema by appending a new `(version, ...)` entry. Statements are
/// `IF NOT EXISTS` so first-run on a database created by the old ad-hoc
/// `init_db` (bare `events`/`blobs`) is idempotent and never wipes data.
pub const MIGRATIONS: &[(i64, &str, &str)] = &[
    (
        1,
        "core_local_first_tables",
        "CREATE TABLE IF NOT EXISTS events (
            id          TEXT PRIMARY KEY,
            type        TEXT NOT NULL,
            hlc_wall    INTEGER NOT NULL,
            hlc_counter INTEGER NOT NULL,
            hlc_device  TEXT NOT NULL,
            payload     TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_events_hlc
            ON events (hlc_wall, hlc_counter, hlc_device);
         CREATE TABLE IF NOT EXISTS blobs (
            key  TEXT PRIMARY KEY,
            data BLOB NOT NULL
         );
         -- [device-local] this install's identity (single-row).
         CREATE TABLE IF NOT EXISTS local_device (
            id             INTEGER PRIMARY KEY CHECK (id = 1),
            device_id      TEXT NOT NULL,
            display_name   TEXT,
            created_at     TEXT NOT NULL,
            last_opened_at TEXT NOT NULL
         );
         -- [device-local] key/value config store. Backs the synchronous settings
         -- seam (localKV): every `read-aware-*` preference is one row of JSON.
         CREATE TABLE IF NOT EXISTS app_kv (
            key        TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
         );",
    ),
    (
        2,
        "library_annotation_projections",
        // v1-runtime tables. Typed columns for everything the app queries/sorts.
        // Pragmatic deviations from the normalized event-sourced target
        // (docs/archive/designs/sqlite-schema.sql), documented so the drift is intentional:
        //   - `books` is denormalized: progress (as JSON) and collection_id live
        //     inline instead of in reading_positions / book_collection_memberships,
        //     mirroring the interim LibraryBook shape for a zero-risk swap.
        //   - covers stay inline data URLs (`cover_url`); only the large book file
        //     goes to the blob store (key `bookfile:<id>`).
        //   - highlights + notes share one typed `annotations` table (the current
        //     unified store), not separate highlights/notes tables.
        //   - no cross-table FKs yet (matches the current FK-less IndexedDB).
        "CREATE TABLE IF NOT EXISTS books (
            id               TEXT PRIMARY KEY,
            title            TEXT NOT NULL,
            author           TEXT NOT NULL,
            format           TEXT NOT NULL,
            file_name        TEXT NOT NULL,
            mime_type        TEXT,
            file_size        INTEGER NOT NULL,
            cover_url        TEXT,
            cover_checked    INTEGER NOT NULL DEFAULT 0,
            created_at       TEXT NOT NULL,
            updated_at       TEXT NOT NULL,
            last_opened_at   TEXT,
            progress_percent REAL NOT NULL DEFAULT 0,
            reading_status   TEXT NOT NULL DEFAULT 'unread',
            progress_json    TEXT,
            starred          INTEGER NOT NULL DEFAULT 0,
            collection_id    TEXT
         );
         CREATE INDEX IF NOT EXISTS ix_books_collection ON books (collection_id);
         CREATE TABLE IF NOT EXISTS collections (
            id         TEXT PRIMARY KEY,
            name       TEXT NOT NULL,
            created_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS annotations (
            id           TEXT PRIMARY KEY,
            book_id      TEXT NOT NULL,
            type         TEXT NOT NULL,
            cfi_range    TEXT,
            chapter_href TEXT,
            text         TEXT NOT NULL,
            color        TEXT,
            style        TEXT,
            content      TEXT,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS ix_annotations_book_type ON annotations (book_id, type);",
    ),
    (
        3,
        "domain_events_blob_registry_outbox",
        // Cloud-readiness pass. Brings the live database up to the target
        // sync-infrastructure shape (docs/archive/designs/sqlite-schema.sql):
        //   - `domain_events` replaces the bare `events` table (full envelope:
        //     schema_version, aggregate, actor, created_at vs ingested_at).
        //     Existing rows (none in practice — the old log had no producers)
        //     are carried over, then the old table is dropped.
        //   - `event_sync_state` / `blob_sync_state` are the push outboxes; the
        //     sync engine (not yet built) consumes them. Rows accumulate as
        //     'pending' until then — that is the point of an outbox.
        //   - `blob_objects` is the blob registry; BYTES move out of SQLite to
        //     `<app_data>/blobs/` (see `externalize_inline_blobs`, which runs
        //     right after this migration and drops the inline `blobs` table).
        //   - On a fresh install v1 creates `events`/`blobs` and this migration
        //     immediately retires them — a harmless one-time quirk, cheaper than
        //     editing the already-shipped v1 SQL.
        "CREATE TABLE IF NOT EXISTS domain_events (
            id             TEXT PRIMARY KEY,
            type           TEXT NOT NULL,
            schema_version INTEGER NOT NULL DEFAULT 1,
            hlc_wall_ms    INTEGER NOT NULL,
            hlc_counter    INTEGER NOT NULL,
            hlc_device     TEXT NOT NULL,
            aggregate_type TEXT,
            aggregate_id   TEXT,
            payload_json   TEXT NOT NULL,
            actor_id       TEXT NOT NULL DEFAULT 'local',
            created_at     TEXT NOT NULL,
            ingested_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         );
         CREATE UNIQUE INDEX IF NOT EXISTS ix_domain_events_hlc
            ON domain_events (hlc_wall_ms, hlc_counter, hlc_device);
         CREATE INDEX IF NOT EXISTS ix_domain_events_type ON domain_events (type);
         CREATE INDEX IF NOT EXISTS ix_domain_events_aggregate
            ON domain_events (aggregate_type, aggregate_id);
         INSERT OR IGNORE INTO domain_events
            (id, type, schema_version, hlc_wall_ms, hlc_counter, hlc_device,
             payload_json, actor_id, created_at)
            SELECT id, type, 1, hlc_wall, hlc_counter, hlc_device, payload, 'local',
                   strftime('%Y-%m-%dT%H:%M:%fZ', hlc_wall / 1000.0, 'unixepoch')
            FROM events;
         DROP TABLE IF EXISTS events;
         CREATE TABLE IF NOT EXISTS event_sync_state (
            event_id   TEXT PRIMARY KEY REFERENCES domain_events(id) ON DELETE CASCADE,
            push_state TEXT NOT NULL DEFAULT 'pending',
            pushed_at  TEXT,
            remote_id  TEXT,
            last_error TEXT,
            updated_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS ix_event_sync_state_push
            ON event_sync_state (push_state, updated_at)
            WHERE push_state IN ('pending','failed');
         CREATE TABLE IF NOT EXISTS blob_objects (
            key              TEXT PRIMARY KEY,
            kind             TEXT NOT NULL,
            mime_type        TEXT,
            byte_size        INTEGER,
            sha256           TEXT,
            storage_uri      TEXT,
            sync_required    INTEGER NOT NULL DEFAULT 1,
            created_at       TEXT NOT NULL,
            last_accessed_at TEXT,
            deleted_at       TEXT
         );
         CREATE INDEX IF NOT EXISTS ix_blob_objects_kind ON blob_objects (kind);
         CREATE INDEX IF NOT EXISTS ix_blob_objects_sha256 ON blob_objects (sha256);
         CREATE TABLE IF NOT EXISTS blob_sync_state (
            blob_key   TEXT PRIMARY KEY REFERENCES blob_objects(key) ON DELETE CASCADE,
            push_state TEXT NOT NULL DEFAULT 'pending',
            pushed_at  TEXT,
            remote_uri TEXT,
            last_error TEXT,
            updated_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS ix_blob_sync_state_push
            ON blob_sync_state (push_state, updated_at)
            WHERE push_state IN ('pending','failed');",
    ),
    (
        4,
        "annotations_fts_index",
        // [local index] Full-text search over annotations (highlights, notes,
        // asks) — the retrieval half of "FTS + structured signals" (no vector
        // store; docs/architecture/agent-architecture.md).
        //
        // CJK handling: fts5's unicode61 tokenizer does not segment CJK (a han
        // run becomes ONE token) and trigram needs >= 3 chars per query — but
        // the most common Chinese query is a 2-char word. So text is
        // pre-segmented by `ra_fts_segment` (a registered SQL function) into
        // overlapping CJK bigrams plus plain alphanumeric words
        // ("养成好习惯" -> "养成 成好 好习 习惯"); queries run through the same
        // segmentation (see `fts_match_expr`), giving exact 2-char matches,
        // prefix matches for single CJK chars, and word/prefix for English.
        //
        // A plain fts5 table (id UNINDEXED) rather than external-content: the
        // content option couples to rowids, which VACUUM may renumber for
        // TEXT-pk tables. Deletes scan by id — fine at annotation scale.
        // Droppable/rebuildable: the DELETE+INSERT pair below is also the
        // repair recipe. Kept in sync by triggers; writes from a bare sqlite3
        // shell (no ra_fts_segment) will fail — use the app's connection.
        "CREATE VIRTUAL TABLE IF NOT EXISTS annotations_fts USING fts5(
            id UNINDEXED,
            book_id UNINDEXED,
            type UNINDEXED,
            text,
            content,
            tokenize = 'unicode61'
         );
         CREATE TRIGGER IF NOT EXISTS trg_annotations_fts_insert
         AFTER INSERT ON annotations BEGIN
            INSERT INTO annotations_fts (id, book_id, type, text, content)
            VALUES (new.id, new.book_id, new.type,
                    ra_fts_segment(new.text), ra_fts_segment(COALESCE(new.content, '')));
         END;
         CREATE TRIGGER IF NOT EXISTS trg_annotations_fts_update
         AFTER UPDATE ON annotations BEGIN
            DELETE FROM annotations_fts WHERE id = old.id;
            INSERT INTO annotations_fts (id, book_id, type, text, content)
            VALUES (new.id, new.book_id, new.type,
                    ra_fts_segment(new.text), ra_fts_segment(COALESCE(new.content, '')));
         END;
         CREATE TRIGGER IF NOT EXISTS trg_annotations_fts_delete
         AFTER DELETE ON annotations BEGIN
            DELETE FROM annotations_fts WHERE id = old.id;
         END;
         DELETE FROM annotations_fts;
         INSERT INTO annotations_fts (id, book_id, type, text, content)
            SELECT id, book_id, type, ra_fts_segment(text), ra_fts_segment(COALESCE(content, ''))
            FROM annotations;",
    ),
    (
        5,
        "memories_projection",
        // Agent long-term memory (docs/architecture/data-model.md), replacing the
        // webview-IndexedDB interim store. Pragmatic v1 of the documented
        // shape: today's runtime signals only (importance/evidence/pinned/
        // status); confidence, recency_at, superseded_by and memory_evidence
        // arrive with the consolidation pipeline that produces them.
        // Rows are soft-state: superseded/forgotten stay for auditability.
        "CREATE TABLE IF NOT EXISTS memories (
            id             TEXT PRIMARY KEY,
            scope          TEXT NOT NULL,
            kind           TEXT NOT NULL,
            content        TEXT NOT NULL,
            importance     REAL NOT NULL,
            evidence_count INTEGER NOT NULL,
            pinned         INTEGER NOT NULL DEFAULT 0,
            status         TEXT NOT NULL DEFAULT 'active',
            created_at     TEXT NOT NULL,
            updated_at     TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS ix_memories_scope_status
            ON memories (scope, status);",
    ),
    (
        6,
        "ai_chat_projections",
        // AI 对话转录（docs/archive/designs/sqlite-schema.sql 的 ai_conversations/ai_messages），
        // 替代 app_kv 里一个 key 装整个 conversations map 的 JSON。务实 v1，
        // 偏差有意为之：
        //   - id 即今天的存储 id（bookId 或 "__global__"），不设 book_id 列/FK
        //     （全局线程无书；与现有 FK-less 投影表一致）。
        //   - attachments/parts 内联 JSON 列，不建 ai_message_attachments 表 ——
        //     事件溯源落地时随重放一起规范化。
        //   - 无 status/model 列（流式恢复/审计特性到来时追加）。
        //   - 清空对话 = 删 messages + 在会话行留 cleared_at 墓碑（同步语义照文档）。
        "CREATE TABLE IF NOT EXISTS ai_conversations (
            id         TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            cleared_at TEXT
         );
         CREATE TABLE IF NOT EXISTS ai_messages (
            id               TEXT PRIMARY KEY,
            conversation_id  TEXT NOT NULL,
            role             TEXT NOT NULL,
            seq              INTEGER NOT NULL,
            content          TEXT NOT NULL,
            created_at       TEXT NOT NULL,
            attachments_json TEXT,
            parts_json       TEXT
         );
         CREATE UNIQUE INDEX IF NOT EXISTS ix_ai_messages_conversation_seq
            ON ai_messages (conversation_id, seq);",
    ),
    (
        7,
        "ai_message_error",
        // 消息级失败标记（失败的轮次直接显形在消息上，带内联重试）；
        // NULL = 正常消息。
        "ALTER TABLE ai_messages ADD COLUMN error TEXT;",
    ),
    (
        8,
        "domain_events_origin",
        // 事件的软件行为体来源：'user'（用户直接操作）、'agent'（阅读 agent）、
        // 'system'（后台机制）、'plugin:<id>'（插件数据 API 写入）。与 actor_id
        // （操作者身份）正交；插件写入的审计与卸载补偿都建立在这一列上。
        "ALTER TABLE domain_events ADD COLUMN origin TEXT NOT NULL DEFAULT 'user';",
    ),
    (
        9,
        "vocabulary_reading_time_projections",
        // 生词本与阅读时长的 SQLite 投影（docs/archive/designs/sqlite-schema.sql）：
        // 替代 app_kv 里的 read-aware-vocabulary / read-aware-reading-stats
        // JSON blob。两者的事件（vocabulary.*、book.timeRecorded）已在
        // 日志双写；这些表是可重放的读模型。
        "CREATE TABLE IF NOT EXISTS vocabulary_entries (
            id         TEXT NOT NULL PRIMARY KEY,
            term       TEXT NOT NULL,
            language   TEXT NOT NULL,
            entry_json TEXT NOT NULL,
            context    TEXT,
            book_id    TEXT,
            book_title TEXT,
            added_at   TEXT NOT NULL,
            removed_at TEXT
         );
         CREATE INDEX IF NOT EXISTS ix_vocabulary_added
            ON vocabulary_entries (added_at);
         CREATE TABLE IF NOT EXISTS reading_time_totals (
            book_id          TEXT NOT NULL PRIMARY KEY,
            total_ms         INTEGER NOT NULL DEFAULT 0,
            first_started_at INTEGER,
            last_read_at     INTEGER
         );
         CREATE TABLE IF NOT EXISTS reading_time_daily (
            book_id   TEXT NOT NULL,
            local_day TEXT NOT NULL,
            ms        INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (book_id, local_day)
         );
         CREATE TABLE IF NOT EXISTS reading_time_hourly (
            book_id    TEXT NOT NULL,
            local_hour INTEGER NOT NULL,
            ms         INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (book_id, local_hour)
         );",
    ),
    (
        10,
        "plugin_documents",
        // 插件文档集合：插件的结构化私有数据（KV 之上、核心域之下的一层）。
        // 生命周期归插件（卸载即清）；book_id/anchor 是可选出处索引（无书籍
        // 级联——删书后文档存活，出处只是引用不是归属）。
        "CREATE TABLE IF NOT EXISTS plugin_documents (
            plugin_id  TEXT NOT NULL,
            collection TEXT NOT NULL,
            id         TEXT NOT NULL,
            json       TEXT NOT NULL,
            book_id    TEXT,
            anchor     TEXT,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (plugin_id, collection, id)
         );
         CREATE INDEX IF NOT EXISTS ix_plugin_documents_book
            ON plugin_documents (plugin_id, collection, book_id);
         CREATE INDEX IF NOT EXISTS ix_plugin_documents_updated
            ON plugin_documents (plugin_id, collection, updated_at);",
    ),
    (
        11,
        "shelf_event_vocabulary",
        // reading 域并入 shelf（其 stats 面）后，事件词汇随之更名：阅读事实
        // 挂回 book 聚合（book.progressed / book.timeRecorded）。历史行一并
        // 改写 —— 重放、校验与 genesis 幂等检查从此只认新名。payload 形状
        // 不变，语义不变，纯改名。
        "UPDATE domain_events SET type = 'book.progressed'
          WHERE type = 'reading.progressed';
         UPDATE domain_events SET type = 'book.timeRecorded'
          WHERE type = 'reading.timeRecorded';",
    ),
    (
        12,
        "sync_profile_and_cursors",
        // [device-local] 同步引擎的本机运行状态（docs/architecture/sync-engine.md，
        // 表形状照 docs/archive/designs/sqlite-schema.sql）。sync_profile 单行：账号连接与
        // E2E 密钥引用（encryption_key_ref 指向 secrets.rs 条目，不存密钥
        // 材料）；sync_cursors 按 feed 记"拉到哪了"——remote_cursor 是中继的
        // server_seq，HLC 三列是已合并的最新事件戳。sync_devices（非对称
        // 设备信任）留给 v2，此处不建。
        "CREATE TABLE IF NOT EXISTS sync_profile (
            id                 INTEGER PRIMARY KEY CHECK (id = 1),
            sync_enabled       INTEGER NOT NULL DEFAULT 0,
            remote_account_id  TEXT,
            encryption_key_ref TEXT,
            last_push_at       TEXT,
            last_pull_at       TEXT,
            updated_at         TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS sync_cursors (
            feed_name     TEXT PRIMARY KEY,
            remote_cursor TEXT,
            hlc_wall_ms   INTEGER,
            hlc_counter   INTEGER,
            hlc_device    TEXT,
            updated_at    TEXT NOT NULL
         );",
    ),
    (
        13,
        "booktext_blobs_are_derivable",
        // booktext:* 是从 bookfile 派生的缓存，早期 blob_kind() 没有映射它，
        // 落成 kind='unknown' / sync_required=1 —— 会被同步引擎当用户数据
        // 推给中继。改正历史行并清掉它们误入的 outbox；blob_kind() 同步
        // 加了 'booktext' 前缀映射，新行不再走错。
        "UPDATE blob_objects SET kind = 'book_text', sync_required = 0
          WHERE key LIKE 'booktext:%';
         DELETE FROM blob_sync_state WHERE blob_key LIKE 'booktext:%';",
    ),
    (
        14,
        "sync_bookkeeping_account",
        // event_sync_state/blob_sync_state/sync_cursors 都是"对某个账号的邮筒
        // 推到哪、拉到哪"的记账——换账号连接时它们必须清零重来，否则历史
        // 事件永远不会推给新账号（首次双桌面实测发现）。这列记录记账归属的
        // 账号；它故意不随登出清空（remote_account_id 会清），这样断开重连
        // 同一账号不触发无谓的全量重推，连上不同账号则一定触发。NULL 表示
        // 归属未知（本迁移之前的库），下次连接一律按换账号重置——中继邮筒
        // 按 event_id 去重，重推是幂等的，宁可多推不可漏推。
        "ALTER TABLE sync_profile ADD COLUMN bookkeeping_account_id TEXT;",
    ),
    (
        15,
        "synced_preferences",
        // [projection] 漫游偏好：preference.changed 事件的投影（key 级
        // last-writer-wins，HLC 序天然给出）。value_json 是该偏好命名空间的
        // 完整设置对象。哪些命名空间漫游由 TS 侧 allowlist 决定
        // （platform/roaming-preferences.ts）；OS 集成类、快捷键、密钥
        // 永远不进这张表。
        "CREATE TABLE IF NOT EXISTS synced_preferences (
            key        TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
         );",
    ),
    (
        16,
        "book_aliases",
        // [projection] book.merged 的改道表：被合并的书籍 id → 保留者 id。
        // 迟到的事件（另一台设备在看到合并前对旧 id 的进度/标注写入）经它
        // 改道到保留者；重放可完整重建。链式合并在 apply 时压平
        // （keep_id 永远指向最终保留者，不成链）。
        "CREATE TABLE IF NOT EXISTS book_aliases (
            merged_id TEXT PRIMARY KEY,
            keep_id   TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS ix_book_aliases_keep ON book_aliases (keep_id);",
    ),
    (
        17,
        "chapter_digests",
        // [projection] book.chapterDigested 的物化：每本书每个已读完章节
        // 一行（摘要 + 人物名录 JSON）。完全由事件流重建；同章新事件
        // （digest_version 升级或重放）整行覆盖。
        "CREATE TABLE IF NOT EXISTS chapter_digests (
            book_id         TEXT NOT NULL,
            chapter_index   INTEGER NOT NULL,
            chapter_href    TEXT,
            summary         TEXT NOT NULL,
            characters_json TEXT NOT NULL DEFAULT '[]',
            digest_version  INTEGER NOT NULL DEFAULT 1,
            updated_at      TEXT NOT NULL,
            PRIMARY KEY (book_id, chapter_index)
         );",
    ),
    (
        18,
        "chapter_digest_relations",
        // [projection] digestVersion 2：章节纪要长出关系边（叙事图）。
        // 旧行留空数组——v1 摘要会被空闲管线按版本号逐章重算。
        "ALTER TABLE chapter_digests ADD COLUMN relations_json TEXT NOT NULL DEFAULT '[]';",
    ),
    (
        19,
        "requeue_rejected_blobs",
        // [device-local] 分块上传落地：中继的"单文件 50MB"上限没了，此前
        // 因它被 413 永久拒收（rejected）的大书现在能传了。rejected 是
        // "中继的最终答复、永不重试"——上传能力变了，答复就过期了：全部
        // 重新入队一次。真正超配额的会再次被拒（这次带准确的配额理由），
        // 幂等无害；本地根本没字节的（manifest-only）会被引擎标回 rejected。
        "UPDATE blob_sync_state
            SET push_state = 'pending', last_error = NULL,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE push_state = 'rejected';",
    ),
    (
        20,
        "book_narrativity",
        // [projection] book.narrativityClassified 的物化：书的叙事性分类
        // （'narrative' / 'expository'）。剧透围栏与纪要口径的分流信号；
        // NULL = 未分类（空闲管线首次提炼该书前先分类）。
        "ALTER TABLE books ADD COLUMN narrativity TEXT;",
    ),
    (
        21,
        "chapter_digest_flavor",
        // [projection] 纪要口径落行：narrative 抽人物图、expository 抽概念图。
        // NULL = narrative（口径分流之前的旧行）；书被重新分类后口径不符的
        // 行会被空闲管线按章重算（同章新事件整行覆盖）。
        "ALTER TABLE chapter_digests ADD COLUMN flavor TEXT;",
    ),
    (
        22,
        "ai_messages_seq_not_unique",
        // seq 是"保存时该设备转录数组的下标"——单设备视角的显示顺序提示,
        // 不是跨设备不变量。书线程的 conversation_id 就是裸 bookId,两台设备
        // 各自聊过同一本书,双方事件流里必然出现同 (conversation_id, seq)
        // 而 messageId 不同的消息;v6 的唯一索引让 apply_remote_events 与
        // 重放兜底在此双双炸掉,整个合并事务回滚、游标卡死。降级为普通
        // 索引;展示顺序由 (seq, created_at, id) 的确定性复合序给出
        // (chat.rs),两台设备的消息按时间自然交错。
        "DROP INDEX IF EXISTS ix_ai_messages_conversation_seq;
         CREATE INDEX IF NOT EXISTS ix_ai_messages_conversation
            ON ai_messages (conversation_id, seq);",
    ),
    (
        23,
        "sync_profile_projections_stale",
        // [device-local] 大批量落后事件的"攒页重放"标记:拉取循环把整页
        // 事件只写进日志(stage_remote_events)、投影先不动,全部拉完后
        // 统一重放一次(finalize_staged_events)。此列在 stage 置 1、
        // finalize 重放后清 0——攒的过程中断电,启动恢复与下轮拉取开头
        // 都会按它补一次重放,幂等。
        "ALTER TABLE sync_profile ADD COLUMN projections_stale INTEGER NOT NULL DEFAULT 0;",
    ),
    (
        24,
        "book_cover_projection",
        // Covers become a projection of `book.coverExtracted` instead of a
        // device-local data-URL cache: `cover_status` is what the log says
        // ('unchecked' | 'ready' | 'none'), `cover_blob_key` names the synced
        // `cover:` blob. The transient 'legacy' status marks rows whose
        // artwork still sits inline in `cover_url`; `materialize_legacy_covers`
        // moves it into the blob store right after this migration, and v25
        // retires the old columns.
        "ALTER TABLE books ADD COLUMN cover_status TEXT NOT NULL DEFAULT 'unchecked';
         ALTER TABLE books ADD COLUMN cover_blob_key TEXT;
         UPDATE books SET cover_status = CASE
            WHEN cover_url IS NOT NULL AND cover_url != '' THEN 'legacy'
            WHEN cover_checked = 1 THEN 'none'
            ELSE 'unchecked' END;",
    ),
    (
        25,
        "books_drop_cover_cache",
        "ALTER TABLE books DROP COLUMN cover_url;
         ALTER TABLE books DROP COLUMN cover_checked;",
    ),
    (
        26,
        "sync_verification_checkpoints_pending_time",
        // Four things land together because they are one story: making the
        // sync bookkeeping EXACT instead of pessimistic.
        //
        // 1. `push_state = 'unverified'` — "we do not know whether THIS
        //    mailbox holds it". An account adoption (or a bookkeeping
        //    migration) no longer blanket-marks the log `pending` (which
        //    re-uploaded everything); rows go `unverified` and the engine
        //    asks the relay by id / by HEAD, so only what is truly absent
        //    gets pushed. Partial indexes keep the two verification scans
        //    O(unverified).
        // 2. Bookkeeping backfill. v14 added `bookkeeping_account_id`
        //    without filling it, so a connection that predates v14 reset
        //    wholesale on its next reconnect (measured: 47k events + 250 MB
        //    of blobs re-uploaded for a same-account re-login). A profile
        //    that is connected right now has a cursor that belongs to
        //    `remote_account_id` by construction (the pull loop only ever
        //    runs against the current connection), so adopt that account —
        //    and hand the marks to verification rather than trusting them:
        //    a pre-v14 account switch could have left `synced` marks earned
        //    against another mailbox.
        // 3. `reading_time_pending` [device-local]: the tracker's accrual
        //    buffer. A tick adds to a (book, day, hour) bucket here; the
        //    `book.timeRecorded` event is minted only when the bucket closes
        //    (hour rolls over, book closes, app hides), and the flush deletes
        //    the bucket in the same transaction. A crash loses nothing (the
        //    bucket is flushed at next boot) and the dominant event type
        //    drops from ~12 to ~1 per reading hour.
        // 4. `projection_checkpoints` [device-local]: the replay accelerator
        //    and the bootstrap unit. A checkpoint is a `snapshot:` blob (a
        //    SQLite file of every derived table at an HLC/seq frontier);
        //    replay restores the newest checkpoint older than the events
        //    being merged and applies only the tail, and a new device
        //    restores the account's published checkpoint instead of
        //    replaying the whole mailbox. `log_complete = 0` marks a device
        //    still backfilling the pre-frontier log behind such a restore.
        "CREATE INDEX IF NOT EXISTS ix_event_sync_state_unverified
            ON event_sync_state (updated_at) WHERE push_state = 'unverified';
         CREATE INDEX IF NOT EXISTS ix_blob_sync_state_unverified
            ON blob_sync_state (updated_at) WHERE push_state = 'unverified';
         INSERT OR IGNORE INTO event_sync_state (event_id, updated_at)
             SELECT id, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM domain_events
              WHERE EXISTS (SELECT 1 FROM sync_profile
                             WHERE id = 1 AND bookkeeping_account_id IS NULL
                               AND remote_account_id IS NOT NULL AND sync_enabled = 1);
         UPDATE event_sync_state
            SET push_state = 'unverified', remote_id = NULL, pushed_at = NULL,
                last_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE EXISTS (SELECT 1 FROM sync_profile
                         WHERE id = 1 AND bookkeeping_account_id IS NULL
                           AND remote_account_id IS NOT NULL AND sync_enabled = 1);
         INSERT OR IGNORE INTO blob_sync_state (blob_key, updated_at)
             SELECT key, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM blob_objects
              WHERE sync_required = 1 AND deleted_at IS NULL
                AND EXISTS (SELECT 1 FROM sync_profile
                             WHERE id = 1 AND bookkeeping_account_id IS NULL
                               AND remote_account_id IS NOT NULL AND sync_enabled = 1);
         UPDATE blob_sync_state
            SET push_state = 'unverified', remote_uri = NULL, pushed_at = NULL,
                last_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE EXISTS (SELECT 1 FROM sync_profile
                         WHERE id = 1 AND bookkeeping_account_id IS NULL
                           AND remote_account_id IS NOT NULL AND sync_enabled = 1);
         UPDATE sync_profile SET bookkeeping_account_id = remote_account_id
          WHERE id = 1 AND bookkeeping_account_id IS NULL
            AND remote_account_id IS NOT NULL AND sync_enabled = 1;
         ALTER TABLE sync_profile ADD COLUMN log_complete INTEGER NOT NULL DEFAULT 1;
         ALTER TABLE sync_profile ADD COLUMN backfill_frontier_seq INTEGER;
         CREATE TABLE IF NOT EXISTS reading_time_pending (
            book_id    TEXT NOT NULL,
            local_day  TEXT NOT NULL,
            local_hour INTEGER NOT NULL,
            ms         INTEGER NOT NULL,
            started_at INTEGER NOT NULL,
            last_at    INTEGER NOT NULL,
            PRIMARY KEY (book_id, local_day, local_hour)
         );
         CREATE TABLE IF NOT EXISTS projection_checkpoints (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            blob_key       TEXT NOT NULL UNIQUE,
            schema_version INTEGER NOT NULL,
            hlc_wall_ms    INTEGER NOT NULL,
            hlc_counter    INTEGER NOT NULL,
            hlc_device     TEXT NOT NULL,
            remote_seq     INTEGER,
            event_count    INTEGER NOT NULL,
            byte_size      INTEGER NOT NULL,
            origin         TEXT NOT NULL,
            published      INTEGER NOT NULL DEFAULT 0,
            created_at     TEXT NOT NULL
         );",
    ),
    (
        27,
        "reading_sessions",
        // Reading is modelled as SESSIONS (docs/architecture/sync-engine.md): one
        // `book.sessionRecorded` event per closed (book, day, hour) bucket
        // carries both the time read and the position reached. The
        // device-local scratch pad `reading_sessions_pending` replaces
        // `reading_time_pending` (same buckets, plus the latest position);
        // page turns overwrite it, the event is minted when the bucket
        // closes. `books.progress_observed_at` is the position's own clock:
        // a session that closes late (a laptop left open while the phone read
        // on) carries an OLDER observation and must not overwrite a newer
        // position, whatever order the events reach the log in.
        // `local_device.reading_time_genesis_at` records that the one-time
        // reading-time backfill ran, so boot no longer replays every
        // time-bearing event to re-derive that the tables match the log.
        "CREATE TABLE IF NOT EXISTS reading_sessions_pending (
            book_id       TEXT NOT NULL,
            local_day     TEXT NOT NULL,
            local_hour    INTEGER NOT NULL,
            ms            INTEGER NOT NULL DEFAULT 0,
            started_at    INTEGER NOT NULL,
            last_at       INTEGER NOT NULL,
            progress_json TEXT,
            PRIMARY KEY (book_id, local_day, local_hour)
         );
         INSERT OR IGNORE INTO reading_sessions_pending
            (book_id, local_day, local_hour, ms, started_at, last_at)
            SELECT book_id, local_day, local_hour, ms, started_at, last_at
              FROM reading_time_pending;
         DROP TABLE IF EXISTS reading_time_pending;
         ALTER TABLE books ADD COLUMN progress_observed_at INTEGER;
         ALTER TABLE local_device ADD COLUMN reading_time_genesis_at TEXT;",
    ),
    (
        28,
        "reading_session_position_at",
        // A position's own clock. `last_at` moves with every tick, so a
        // session left open on a focused device would report an ever-newer
        // `endedAt` and its stale page would win over a position another
        // device observed later. `position_at` moves only when a page turn
        // notes a position; the event carries it as `progress.observedAt`,
        // and that is what last-observed-wins compares.
        "ALTER TABLE reading_sessions_pending ADD COLUMN position_at INTEGER;",
    ),
    (
        29,
        "annotations_fts_by_rowid",
        // The v4 triggers deleted FTS rows `WHERE id = old.id` — an UNINDEXED
        // fts5 column, so every delete/update scanned the whole FTS table.
        // Fine at hundreds of annotations, quadratic at hundreds of thousands
        // (a full replay wipes and re-inserts every annotation: measured as
        // "never finishes" at 200k). The FTS row now shares the annotation
        // row's rowid, so a delete is an O(log n) rowid lookup. `annotations`
        // has a TEXT primary key, so its rowids are implicit and a VACUUM may
        // renumber them: every VACUUM of the main database is followed by
        // `rebuild_annotations_fts` (the same DELETE + INSERT as below).
        "DROP TRIGGER IF EXISTS trg_annotations_fts_insert;
         DROP TRIGGER IF EXISTS trg_annotations_fts_update;
         DROP TRIGGER IF EXISTS trg_annotations_fts_delete;
         CREATE TRIGGER IF NOT EXISTS trg_annotations_fts_insert
         AFTER INSERT ON annotations BEGIN
            INSERT INTO annotations_fts (rowid, id, book_id, type, text, content)
            VALUES (new.rowid, new.id, new.book_id, new.type,
                    ra_fts_segment(new.text), ra_fts_segment(COALESCE(new.content, '')));
         END;
         CREATE TRIGGER IF NOT EXISTS trg_annotations_fts_update
         AFTER UPDATE ON annotations BEGIN
            DELETE FROM annotations_fts WHERE rowid = old.rowid;
            INSERT INTO annotations_fts (rowid, id, book_id, type, text, content)
            VALUES (new.rowid, new.id, new.book_id, new.type,
                    ra_fts_segment(new.text), ra_fts_segment(COALESCE(new.content, '')));
         END;
         CREATE TRIGGER IF NOT EXISTS trg_annotations_fts_delete
         AFTER DELETE ON annotations BEGIN
            DELETE FROM annotations_fts WHERE rowid = old.rowid;
         END;
         DELETE FROM annotations_fts;
         INSERT INTO annotations_fts (rowid, id, book_id, type, text, content)
            SELECT rowid, id, book_id, type, ra_fts_segment(text), ra_fts_segment(COALESCE(content, ''))
            FROM annotations;",
    ),
    (
        30,
        "annotation_keyset_indexes",
        "CREATE INDEX ix_annotations_page ON annotations(created_at DESC, id DESC);
         CREATE INDEX ix_annotations_book_page ON annotations(book_id, created_at DESC, id DESC);
         CREATE INDEX ix_annotations_kind_page ON annotations(type, created_at DESC, id DESC);
         CREATE INDEX ix_annotations_book_kind_page ON annotations(book_id, type, created_at DESC, id DESC);",
    ),
    (
        31,
        "book_removal_cleanup",
        // Device-local recovery intent, not a synced projection. Deletes during
        // replay enqueue too; reinserting surviving books cancels their intent.
        "CREATE TABLE book_removal_cleanup (
            book_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            removed_at TEXT NOT NULL
         );
         CREATE TRIGGER trg_book_removal_cleanup_delete AFTER DELETE ON books BEGIN
            INSERT INTO book_removal_cleanup (book_id, title, removed_at)
            VALUES (old.id, old.title, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
            ON CONFLICT(book_id) DO UPDATE SET title=excluded.title, removed_at=excluded.removed_at;
         END;
         CREATE TRIGGER trg_book_removal_cleanup_restore AFTER INSERT ON books BEGIN
            DELETE FROM book_removal_cleanup WHERE book_id=new.id;
         END;",
    ),
    (32, "plugin_document_revisions", include_str!("plugin_docs_v32.sql")),
    (33, "profile_entity_projections", include_str!("profile_entities_v33.sql")),
    (34, "identity_consolidation_checkpoint", "CREATE TABLE identity_consolidation_checkpoint (id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL);"),
    (35, "context_bundle_versions", include_str!("context_bundles_v35.sql")),
    (36, "context_bundle_source_clock", ""),
    (37, "context_bundle_blob_source_clock", ""),
    (38, "onboarding_receipts", "CREATE TABLE onboarding_receipts (
        owner TEXT NOT NULL, submission_id TEXT NOT NULL, request_hash TEXT NOT NULL,
        revision TEXT NOT NULL, memory_ids_json TEXT NOT NULL,
        PRIMARY KEY (owner, submission_id)
    );"),
    (39, "identity_consolidation_work", "CREATE TABLE identity_consolidation_work (id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL, page_count INTEGER NOT NULL CHECK(page_count BETWEEN 0 AND 4096));
        CREATE TABLE identity_consolidation_pages (page_index INTEGER PRIMARY KEY CHECK(page_index BETWEEN 0 AND 4095), json TEXT NOT NULL);"),
    (40, "identity_work_frontier", include_str!("identity_work_v40.sql")),
    (41, "plugin_update_journal", include_str!("plugin_update_v41.sql")),
    (42, "restored_credential_publications", include_str!("restored_credentials_v42.sql")),
    (43, "annotation_source_range", "ALTER TABLE annotations ADD COLUMN range_json TEXT;"),
    (44, "digest_content_version", "ALTER TABLE chapter_digests ADD COLUMN content_version TEXT;"),
    (45, "interrupted_import_cleanup", "CREATE TABLE book_import_cleanup (book_id TEXT PRIMARY KEY, owner TEXT NOT NULL);
        CREATE TRIGGER trg_import_cleanup_committed AFTER INSERT ON books BEGIN
            DELETE FROM book_import_cleanup WHERE book_id=new.id;
        END;"),
    (46, "atomic_receipts", "CREATE TABLE atomic_receipts (
        owner TEXT NOT NULL, id TEXT NOT NULL, request_hash TEXT NOT NULL,
        metadata_json TEXT NOT NULL, receipt_json TEXT NOT NULL, revisions_json TEXT NOT NULL,
        PRIMARY KEY(owner,id)
    );"),
    (47, "durable_jobs", "CREATE TABLE durable_jobs (
        owner TEXT NOT NULL, id TEXT NOT NULL, plan_json TEXT NOT NULL, state_json TEXT NOT NULL,
        revision TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(owner,id)
    );"),
    (48, "capability_changes", "CREATE TABLE capability_change_state (id INTEGER PRIMARY KEY CHECK(id=1), epoch TEXT NOT NULL);
      INSERT INTO capability_change_state VALUES(1,lower(hex(randomblob(24))));
      CREATE TABLE capability_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, operation TEXT NOT NULL,
        entity_id TEXT NOT NULL, book_id TEXT, plugin_id TEXT, detail TEXT, event_id TEXT
      );
      CREATE INDEX capability_changes_book ON capability_changes(book_id,seq);
      CREATE INDEX capability_changes_plugin ON capability_changes(plugin_id,seq);
      CREATE TABLE capability_change_cursors (
        token TEXT PRIMARY KEY, owner TEXT NOT NULL, selector TEXT NOT NULL, seq INTEGER NOT NULL, epoch TEXT NOT NULL
      );
      CREATE INDEX capability_change_cursors_owner ON capability_change_cursors(owner);
      CREATE TRIGGER capability_change_event_insert AFTER INSERT ON domain_events BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,detail,event_id)
        VALUES('event',NEW.type,COALESCE(NEW.aggregate_id,NEW.id),
          COALESCE(json_extract(NEW.payload_json,'$.bookId'),CASE WHEN NEW.aggregate_type='book' THEN NEW.aggregate_id END),NEW.aggregate_type,NEW.id);
      END;
      CREATE TRIGGER capability_change_event_delete AFTER DELETE ON domain_events BEGIN
        UPDATE capability_change_state SET epoch=lower(hex(randomblob(24))) WHERE id=1;
      END;
      CREATE TRIGGER capability_change_document_insert AFTER INSERT ON plugin_documents BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,plugin_id,detail)
        VALUES('document','put',NEW.id,NEW.book_id,NEW.plugin_id,NEW.collection);
      END;
      CREATE TRIGGER capability_change_document_update AFTER UPDATE ON plugin_documents
      WHEN OLD.json IS NOT NEW.json OR OLD.book_id IS NOT NEW.book_id OR OLD.anchor IS NOT NEW.anchor BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,plugin_id,detail)
        SELECT 'document','removed-from-book',OLD.id,OLD.book_id,OLD.plugin_id,OLD.collection WHERE OLD.book_id IS NOT NEW.book_id;
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,plugin_id,detail)
        VALUES('document','put',NEW.id,NEW.book_id,NEW.plugin_id,NEW.collection);
      END;
      CREATE TRIGGER capability_change_document_delete AFTER DELETE ON plugin_documents BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,plugin_id,detail)
        VALUES('document','delete',OLD.id,OLD.book_id,OLD.plugin_id,OLD.collection);
      END;
      CREATE TRIGGER capability_change_setting_insert AFTER INSERT ON app_kv WHEN (NEW.key IN ('read-aware-app-settings','read-aware-general-settings','read-aware-shelf-view','read-aware-shortcuts','read-aware-reader-settings','read-aware-reader-overrides','read-aware-content-typography','read-aware-ai-preferences','read-aware-menu-config','read-aware-ai-config') OR NEW.key GLOB 'read-aware-plugin.*.settings') BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,detail)
        VALUES('setting','invalidate',NEW.key,NULL);
      END;
      CREATE TRIGGER capability_change_setting_update AFTER UPDATE ON app_kv WHEN (NEW.key IN ('read-aware-app-settings','read-aware-general-settings','read-aware-shelf-view','read-aware-shortcuts','read-aware-reader-settings','read-aware-reader-overrides','read-aware-content-typography','read-aware-ai-preferences','read-aware-menu-config','read-aware-ai-config') OR NEW.key GLOB 'read-aware-plugin.*.settings') AND OLD.value_json IS NOT NEW.value_json BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,detail)
        VALUES('setting','invalidate',NEW.key,NULL);
      END;
      CREATE TRIGGER capability_change_setting_delete AFTER DELETE ON app_kv WHEN (OLD.key IN ('read-aware-app-settings','read-aware-general-settings','read-aware-shelf-view','read-aware-shortcuts','read-aware-reader-settings','read-aware-reader-overrides','read-aware-content-typography','read-aware-ai-preferences','read-aware-menu-config','read-aware-ai-config') OR OLD.key GLOB 'read-aware-plugin.*.settings') BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,detail)
        VALUES('setting','invalidate',OLD.key,NULL);
      END;
      CREATE TRIGGER capability_change_retention AFTER INSERT ON capability_changes BEGIN
        DELETE FROM capability_changes WHERE seq<=NEW.seq-100000;
      END;"),
    (49, "capability_change_book_routes", "DROP TRIGGER capability_change_event_insert;
      CREATE TRIGGER capability_change_event_insert AFTER INSERT ON domain_events BEGIN
        UPDATE capability_change_state SET epoch=lower(hex(randomblob(24))) WHERE NEW.type IN ('backup.restoreChunk','backup.restored');
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,detail,event_id)
        SELECT 'event',NEW.type,COALESCE(NEW.aggregate_id,NEW.id),CASE
        WHEN NEW.type LIKE 'memory.%' THEN
          (SELECT CASE WHEN json_extract(e.payload_json,'$.scope')='book' THEN json_extract(e.payload_json,'$.bookId') END
           FROM domain_events e WHERE e.aggregate_id=NEW.aggregate_id AND e.type IN ('memory.promoted','memory.revised')
             AND json_type(e.payload_json,'$.scope') IS NOT NULL ORDER BY e.hlc_wall_ms DESC,e.hlc_counter DESC,e.hlc_device DESC LIMIT 1)
        WHEN NEW.type='context.bundlePublished' THEN CASE WHEN json_extract(NEW.payload_json,'$.content.scope.kind')='book' THEN json_extract(NEW.payload_json,'$.content.scope.id') END
        ELSE COALESCE(json_extract(NEW.payload_json,'$.bookId'),
          CASE WHEN NEW.aggregate_type='book' THEN NEW.aggregate_id END,
          (SELECT json_extract(e.payload_json,'$.bookId') FROM domain_events e
           WHERE e.aggregate_id=NEW.aggregate_id AND e.type IN ('highlight.created','note.created','ask.recorded','aiConversation.started')
           ORDER BY e.hlc_wall_ms DESC,e.hlc_counter DESC,e.hlc_device DESC LIMIT 1),
          (SELECT book_id FROM annotations WHERE id=NEW.aggregate_id),
          (SELECT json_extract(e.payload_json,'$.bookId') FROM domain_events e WHERE e.type='aiConversation.started'
            AND e.aggregate_id=json_extract(NEW.payload_json,'$.conversationId') ORDER BY e.hlc_wall_ms DESC,e.hlc_counter DESC,e.hlc_device DESC LIMIT 1),
          (SELECT id FROM books WHERE id=json_extract(NEW.payload_json,'$.conversationId')))
      END,NEW.aggregate_type,NEW.id WHERE NEW.type<>'book.merged';
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,detail,event_id)
        SELECT 'event',NEW.type,value,value,'book',NEW.id FROM json_each(json_array(json_extract(NEW.payload_json,'$.keepId'),json_extract(NEW.payload_json,'$.mergedId')))
          WHERE NEW.type='book.merged' AND type='text';
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,detail,event_id)
        SELECT 'event',NEW.type,NEW.aggregate_id,json_extract(e.payload_json,'$.bookId'),NEW.aggregate_type,NEW.id
          FROM domain_events e WHERE NEW.type='memory.revised' AND json_type(NEW.payload_json,'$.scope') IS NOT NULL
          AND e.id=(SELECT p.id FROM domain_events p WHERE p.id<>NEW.id AND p.aggregate_id=NEW.aggregate_id AND p.type IN ('memory.promoted','memory.revised')
            AND json_type(p.payload_json,'$.scope') IS NOT NULL ORDER BY p.hlc_wall_ms DESC,p.hlc_counter DESC,p.hlc_device DESC LIMIT 1)
          AND json_extract(e.payload_json,'$.scope')='book'
          AND (json_extract(NEW.payload_json,'$.scope')<>'book' OR json_extract(e.payload_json,'$.bookId') IS NOT json_extract(NEW.payload_json,'$.bookId'));
        INSERT INTO capability_changes(kind,operation,entity_id)
        SELECT 'setting','invalidate',json_extract(NEW.payload_json,'$.key') WHERE NEW.type='preference.changed' AND json_extract(NEW.payload_json,'$.key')<>'read-aware-reader-overrides';
        INSERT INTO capability_changes(kind,operation,entity_id,book_id)
        SELECT 'setting','invalidate','read-aware-reader-overrides',j.key FROM (SELECT key FROM json_each((CASE WHEN NEW.type='preference.changed' AND json_extract(NEW.payload_json,'$.key')='read-aware-reader-overrides' AND json_type(NEW.payload_json,'$.value')='object' THEN json_extract(NEW.payload_json,'$.value') ELSE '{}' END)) UNION SELECT key FROM json_each(COALESCE((SELECT CASE WHEN json_type(p.payload_json,'$.value')='object' THEN json_extract(p.payload_json,'$.value') ELSE '{}' END FROM domain_events p WHERE p.id<>NEW.id AND p.type='preference.changed' AND json_extract(p.payload_json,'$.key')='read-aware-reader-overrides' ORDER BY p.hlc_wall_ms DESC,p.hlc_counter DESC,p.hlc_device DESC LIMIT 1),'{}'))) j
        WHERE NEW.type='preference.changed' AND json_extract(NEW.payload_json,'$.key')='read-aware-reader-overrides'
          AND (SELECT value FROM json_each(COALESCE((SELECT CASE WHEN json_type(p.payload_json,'$.value')='object' THEN json_extract(p.payload_json,'$.value') ELSE '{}' END FROM domain_events p WHERE p.id<>NEW.id AND p.type='preference.changed' AND json_extract(p.payload_json,'$.key')='read-aware-reader-overrides' ORDER BY p.hlc_wall_ms DESC,p.hlc_counter DESC,p.hlc_device DESC LIMIT 1),'{}')) WHERE key=j.key) IS NOT (SELECT value FROM json_each((CASE WHEN NEW.type='preference.changed' AND json_extract(NEW.payload_json,'$.key')='read-aware-reader-overrides' AND json_type(NEW.payload_json,'$.value')='object' THEN json_extract(NEW.payload_json,'$.value') ELSE '{}' END)) WHERE key=j.key);
        INSERT INTO capability_changes(kind,operation,entity_id,book_id,detail,event_id)
        SELECT 'event',NEW.type,b.id,b.id,'book',NEW.id FROM books b
        WHERE NEW.type IN ('collection.renamed','collection.removed') AND b.collection_id=json_extract(NEW.payload_json,'$.collectionId');
        UPDATE capability_changes SET book_id=COALESCE((SELECT keep_id FROM book_aliases WHERE merged_id=book_id),book_id)
          WHERE event_id=NEW.id AND NEW.type<>'book.merged';
      END;
      DROP TRIGGER capability_change_setting_insert;
      CREATE TRIGGER capability_change_setting_insert AFTER INSERT ON app_kv WHEN (NEW.key IN ('read-aware-app-settings','read-aware-general-settings','read-aware-shelf-view','read-aware-shortcuts','read-aware-reader-settings','read-aware-content-typography','read-aware-ai-preferences','read-aware-menu-config','read-aware-ai-config','read-aware-default-mark-color','read-aware-update-channel') OR NEW.key GLOB 'read-aware-plugin.*.settings') BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id) VALUES('setting','invalidate',NEW.key);
      END;
      CREATE TRIGGER capability_change_book_setting_insert AFTER INSERT ON app_kv WHEN NEW.key='read-aware-reader-overrides' BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,book_id)
        SELECT 'setting','invalidate',NEW.key,k.key FROM (SELECT key FROM json_each('{}') UNION SELECT key FROM json_each(NEW.value_json)) k
        WHERE (SELECT value FROM json_each('{}') WHERE key=k.key) IS NOT (SELECT value FROM json_each(NEW.value_json) WHERE key=k.key);
      END;
      DROP TRIGGER capability_change_setting_update;
      CREATE TRIGGER capability_change_setting_update AFTER UPDATE ON app_kv WHEN (NEW.key IN ('read-aware-app-settings','read-aware-general-settings','read-aware-shelf-view','read-aware-shortcuts','read-aware-reader-settings','read-aware-content-typography','read-aware-ai-preferences','read-aware-menu-config','read-aware-ai-config','read-aware-default-mark-color','read-aware-update-channel') OR NEW.key GLOB 'read-aware-plugin.*.settings') AND OLD.value_json IS NOT NEW.value_json BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id) VALUES('setting','invalidate',NEW.key);
      END;
      CREATE TRIGGER capability_change_book_setting_update AFTER UPDATE ON app_kv WHEN NEW.key='read-aware-reader-overrides' BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,book_id)
        SELECT 'setting','invalidate',NEW.key,k.key FROM (SELECT key FROM json_each(OLD.value_json) UNION SELECT key FROM json_each(NEW.value_json)) k
        WHERE (SELECT value FROM json_each(OLD.value_json) WHERE key=k.key) IS NOT (SELECT value FROM json_each(NEW.value_json) WHERE key=k.key);
      END;
      DROP TRIGGER capability_change_setting_delete;
      CREATE TRIGGER capability_change_setting_delete AFTER DELETE ON app_kv WHEN (OLD.key IN ('read-aware-app-settings','read-aware-general-settings','read-aware-shelf-view','read-aware-shortcuts','read-aware-reader-settings','read-aware-content-typography','read-aware-ai-preferences','read-aware-menu-config','read-aware-ai-config','read-aware-default-mark-color','read-aware-update-channel') OR OLD.key GLOB 'read-aware-plugin.*.settings') BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id) VALUES('setting','invalidate',OLD.key);
      END;
      CREATE TRIGGER capability_change_book_setting_delete AFTER DELETE ON app_kv WHEN OLD.key='read-aware-reader-overrides' BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id,book_id)
        SELECT 'setting','invalidate',OLD.key,k.key FROM (SELECT key FROM json_each(OLD.value_json) UNION SELECT key FROM json_each('{}')) k
        WHERE (SELECT value FROM json_each(OLD.value_json) WHERE key=k.key) IS NOT (SELECT value FROM json_each('{}') WHERE key=k.key);
      END;
      UPDATE capability_change_state SET epoch=lower(hex(randomblob(24))) WHERE id=1;"),
    (50, "capability_change_credential_presence", "CREATE TRIGGER capability_change_ai_secret_insert AFTER INSERT ON app_kv
      WHEN NEW.key='read-aware-secret:ai-api-key' OR NEW.key GLOB 'read-aware-secret:ai-api-key.*' BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id) VALUES('setting','invalidate','read-aware-ai-config');
      END;
      CREATE TRIGGER capability_change_ai_secret_update AFTER UPDATE ON app_kv
      WHEN (NEW.key='read-aware-secret:ai-api-key' OR NEW.key GLOB 'read-aware-secret:ai-api-key.*') AND OLD.value_json IS NOT NEW.value_json BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id) VALUES('setting','invalidate','read-aware-ai-config');
      END;
      CREATE TRIGGER capability_change_ai_secret_delete AFTER DELETE ON app_kv
      WHEN OLD.key='read-aware-secret:ai-api-key' OR OLD.key GLOB 'read-aware-secret:ai-api-key.*' BEGIN
        INSERT INTO capability_changes(kind,operation,entity_id) VALUES('setting','invalidate','read-aware-ai-config');
      END;
      UPDATE capability_change_state SET epoch=lower(hex(randomblob(24))) WHERE id=1;"),
    (51, "credential_publication_sources", "ALTER TABLE restored_credential_publications ADD COLUMN source_json TEXT;"),
    (52, "book_spoiler_policy", "ALTER TABLE books ADD COLUMN spoiler_sensitive INTEGER CHECK(spoiler_sensitive IN (0, 1));"),
    (53, "furthest_reading_progress", "UPDATE sync_profile SET projections_stale=1 WHERE log_complete=0;"),
    // v53 kept the FURTHEST position per book, which made every backward
    // jump unrecoverable (the book reopened at the old page). The resume
    // position is the LAST OBSERVED one again; `recover_logged_progress`
    // settles existing rows from the log under that rule, and an incomplete
    // bootstrap replays once its backfill completes.
    (54, "latest_reading_progress", "UPDATE sync_profile SET projections_stale=1 WHERE log_complete=0;"),
    // `book.imported.sourcePath` (folder imports). No earlier event carries
    // it, so existing rows need no backfill.
    (55, "book_source_path", "ALTER TABLE books ADD COLUMN source_path TEXT;"),
    // Imported font files: the synced registry behind the reader's `user:<id>`
    // font references (`userFont.imported`/`userFont.removed` events project it;
    // the bytes are a `userfont:` blob). `id` is the file's sha256 — content
    // addressing makes the same file imported on two devices converge and
    // re-import idempotent.
    (56, "user_fonts", "CREATE TABLE user_fonts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        format TEXT NOT NULL,
        file_name TEXT NOT NULL DEFAULT '',
        mime_type TEXT NOT NULL DEFAULT '',
        byte_size INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL DEFAULT '',
        blob_key TEXT NOT NULL,
        weight INTEGER NOT NULL DEFAULT 400,
        weight_max INTEGER,
        italic INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
    );
    -- Device-local recovery intent (book_removal_cleanup's pattern): a row
    -- deleted on ANY device — the user's delete or a replayed remote one —
    -- enqueues its blob key for release; re-inserting the font cancels it.
    CREATE TABLE user_font_removal_cleanup (
        font_id TEXT PRIMARY KEY,
        blob_key TEXT NOT NULL,
        removed_at TEXT NOT NULL
    );
    CREATE TRIGGER trg_user_font_removal_cleanup_delete AFTER DELETE ON user_fonts BEGIN
       INSERT INTO user_font_removal_cleanup (font_id, blob_key, removed_at)
       VALUES (old.id, old.blob_key, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(font_id) DO UPDATE SET blob_key=excluded.blob_key, removed_at=excluded.removed_at;
    END;
    CREATE TRIGGER trg_user_font_removal_cleanup_restore AFTER INSERT ON user_fonts BEGIN
       DELETE FROM user_font_removal_cleanup WHERE font_id=new.id;
    END;"),
    // Whether a book's title/author still waits on the reading engine.
    // `book.imported.metadataStatus` sets it, `book.metadataSettled` closes
    // it; NULL is a book imported before either existed (its catch-up keeps
    // the old file-name heuristic).
    (57, "book_metadata_status", "ALTER TABLE books ADD COLUMN metadata_status TEXT;"),
    // Named reading targets (`bookmark.*` events). `target_json` is the
    // canonical BookmarkTarget (bookmarks.rs) without a book id: `book_id`
    // owns that, so book merges re-home a bookmark by one column.
    (58, "bookmarks", "CREATE TABLE bookmarks (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        target_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX ix_bookmarks_book ON bookmarks (book_id, created_at, id);"),
    // The section a bookmark was made in (`bookmark.created.chapterHref`, like
    // an annotation's), so the notes list groups it under its chapter.
    (59, "bookmark_chapter", "ALTER TABLE bookmarks ADD COLUMN chapter_href TEXT;"),
    // A global thread's short title (`aiConversation.titled`, written by the
    // agent after the first exchange). NULL until then; the thread list falls
    // back to the first user message. A clear resets it with the transcript.
    (60, "ai_conversation_title", "ALTER TABLE ai_conversations ADD COLUMN title TEXT;"),
    // Identity consolidation batches an oversized input in memory within one
    // pass; its resumable model-page log (v39/v40) is retired.
    (61, "retire_identity_work_log", "DROP TABLE IF EXISTS identity_consolidation_pages; DROP TABLE IF EXISTS identity_consolidation_work;"),
    // Memory retrieval uses the same segmented FTS as annotations (see v4),
    // instead of a hand-written substring scan.
    (62, "memories_fts_index", "CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
            id UNINDEXED,
            content,
            tokenize = 'unicode61'
         );
         CREATE TRIGGER IF NOT EXISTS trg_memories_fts_insert AFTER INSERT ON memories BEGIN
            INSERT INTO memories_fts (id, content) VALUES (new.id, ra_fts_segment(new.content));
         END;
         CREATE TRIGGER IF NOT EXISTS trg_memories_fts_update AFTER UPDATE OF content ON memories BEGIN
            DELETE FROM memories_fts WHERE id = old.id;
            INSERT INTO memories_fts (id, content) VALUES (new.id, ra_fts_segment(new.content));
         END;
         CREATE TRIGGER IF NOT EXISTS trg_memories_fts_delete AFTER DELETE ON memories BEGIN
            DELETE FROM memories_fts WHERE id = old.id;
         END;
         DELETE FROM memories_fts;
         INSERT INTO memories_fts (id, content) SELECT id, ra_fts_segment(content) FROM memories;"),
    // Opening a collection is a reading fact like opening a book: the shelf
    // orders a collection by the later of its own last opening and its most
    // recently read member. `collection.opened` (projected by apply.rs)
    // keeps it; a collection never opened since has none.
    (63, "collection_last_opened", "ALTER TABLE collections ADD COLUMN last_opened_at TEXT;"),
    // Descriptive metadata by source, tags and the user's rating
    // (book_metadata.rs, docs/features/book-metadata.md). `metadata_extracted`
    // is the extractor generation of the book's `file` values; NULL = never.
    (64, "book_metadata_tags_rating", "CREATE TABLE book_metadata (
        book_id TEXT NOT NULL,
        field TEXT NOT NULL,
        source TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, field, source)
    );
    CREATE TABLE book_tags (
        book_id TEXT NOT NULL,
        tag_key TEXT NOT NULL,
        name TEXT NOT NULL,
        PRIMARY KEY (book_id, tag_key)
    );
    CREATE INDEX ix_book_tags_key ON book_tags (tag_key);
    ALTER TABLE books ADD COLUMN rating REAL;
    ALTER TABLE books ADD COLUMN metadata_extracted INTEGER;"),
    // Covers by source (covers.rs): the reader's own (`user`) and metadata
    // providers' (`plugin:<id>`). The file's cover stays in
    // `books.cover_status` / `cover_blob_key`; the shown cover is resolved
    // from both. Each image is its own `cover:<bookId>:<sha256>` blob.
    (65, "book_covers", "CREATE TABLE book_covers (
        book_id TEXT NOT NULL,
        source TEXT NOT NULL,
        blob_key TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, source)
    );"),
    // `book.spoilerProtectionSet`: the reader's own on/off for a book's
    // spoiler protection, projected onto `books.spoiler_sensitive` (v52's
    // column). No new table; the version exists so an older build's logged
    // but unapplied copies are replayed after the upgrade (below).
    (66, "book_spoiler_protection", ""),
    // Reminders (`reminder.*` events, reminders.rs): system notifications and
    // alarms. `schedule_json` is the canonical schedule; `origin` the actor
    // that created it. What each device scheduled or delivered stays in its
    // own app_kv, never here.
    (67, "reminders", "CREATE TABLE reminders (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        note TEXT,
        schedule_json TEXT NOT NULL,
        alarm INTEGER NOT NULL DEFAULT 0,
        book_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        origin TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX ix_reminders_book ON reminders (book_id);"),
    // Admission deduplicates a new memory against its scope by canonical text.
    // Scanning the scope for that had to give up past a row budget, which made
    // every later save in a large scope fail; the key makes it one lookup.
    // Triggers keep it derived from `content` on every write path (event
    // projection, rebuild, restore), like `memories_fts`.
    (68, "memories_content_key", "ALTER TABLE memories ADD COLUMN content_key TEXT;
    UPDATE memories SET content_key = ra_memory_content_key(content);
    CREATE INDEX ix_memories_scope_content_key ON memories (scope, content_key);
    CREATE TRIGGER trg_memories_content_key_insert AFTER INSERT ON memories BEGIN
        UPDATE memories SET content_key = ra_memory_content_key(new.content) WHERE id = new.id;
    END;
    CREATE TRIGGER trg_memories_content_key_update AFTER UPDATE OF content ON memories BEGIN
        UPDATE memories SET content_key = ra_memory_content_key(new.content) WHERE id = new.id;
    END;"),
    (
        69,
        "book_text_derived_store",
        // A book's derived text left the blob store for its own file under
        // book-text/ (book_text.rs). The old `booktext:` blobs are removed by
        // `purge_legacy_book_text` at every opening (`init_db`): their files
        // are outside any migration's reach, and a restored older archive
        // brings them back with its rows.
        "SELECT 1;",
    ),
    (
        70,
        "blob_remote_release",
        // Device-local intent (book_removal_cleanup's pattern) to delete a
        // synced blob from the relay once this device has released it: the
        // tombstone queues the key, a revival cancels it, and the sync engine
        // deletes only keys no projection names (blob_reclaim.rs). Tombstones
        // released before the queue existed are seeded, so the files of books
        // removed earlier leave the relay too.
        "CREATE TABLE blob_remote_release (
            blob_key TEXT PRIMARY KEY,
            released_at TEXT NOT NULL
         );
         INSERT INTO blob_remote_release (blob_key, released_at)
            SELECT key, deleted_at FROM blob_objects
             WHERE deleted_at IS NOT NULL AND sync_required = 1;
         CREATE TRIGGER trg_blob_remote_release_queue
            AFTER UPDATE OF deleted_at ON blob_objects
            WHEN new.deleted_at IS NOT NULL AND old.deleted_at IS NULL AND new.sync_required = 1
         BEGIN
            INSERT INTO blob_remote_release (blob_key, released_at)
            VALUES (new.key, new.deleted_at)
            ON CONFLICT(blob_key) DO UPDATE SET released_at = excluded.released_at;
         END;
         CREATE TRIGGER trg_blob_remote_release_revive
            AFTER UPDATE OF deleted_at ON blob_objects WHEN new.deleted_at IS NULL
         BEGIN
            DELETE FROM blob_remote_release WHERE blob_key = new.key;
         END;
         CREATE TRIGGER trg_blob_remote_release_insert
            AFTER INSERT ON blob_objects WHEN new.deleted_at IS NULL
         BEGIN
            DELETE FROM blob_remote_release WHERE blob_key = new.key;
         END;",
    ),
    (
        71,
        "dormant_events",
        // Logged events the projections do not reflect yet (dormant.rs): a
        // payload this build cannot apply (`unsupported`), or a stamp too far
        // ahead of every clock this device can trust (`ahead`). Derived from
        // the log like a projection: a replay or a checkpoint restore rewrites
        // it, so it is never synced or merged.
        "CREATE TABLE dormant_events (
            event_id    TEXT PRIMARY KEY,
            event_type  TEXT NOT NULL,
            reason      TEXT NOT NULL CHECK (reason IN ('unsupported', 'ahead')),
            detail      TEXT NOT NULL DEFAULT '',
            hlc_wall_ms INTEGER NOT NULL,
            hlc_counter INTEGER NOT NULL,
            hlc_device  TEXT NOT NULL
         );
         CREATE INDEX ix_dormant_events_reason_hlc
            ON dormant_events (reason, hlc_wall_ms, hlc_counter, hlc_device);",
    ),
    (
        72,
        "reading_observation_counters",
        // Complete a reading position's clock to a full HLC reading
        // (`progress.observedCounter`): the wall part alone cannot order a
        // page turned after seeing a peer's page in the same millisecond of
        // logical time. Absent on older rows and events, which compare as
        // before.
        "ALTER TABLE books ADD COLUMN progress_observed_counter INTEGER;
         ALTER TABLE reading_sessions_pending ADD COLUMN position_counter INTEGER;",
    ),
    (
        73,
        "ai_message_error_code",
        // A failed turn's stable failure code (`ai/auth`, `db/locked`, …) beside
        // its raw `error`: the chat renders its copy, its fix and whether a
        // retry can help from the code, which a transcript read back from the
        // store lost without it. Device-local like `error`; NULL on every
        // event-backed message and on stubs from before the column.
        "ALTER TABLE ai_messages ADD COLUMN error_code TEXT;",
    ),
    (
        74,
        "chat_rows_from_log",
        // Builds before v0.6.5 wrote two event-owned chat columns outside the
        // log; the Rust step (`apply::recover_logged_chat_rows`) settles them
        // on their logged events. No schema change.
        "",
    ),
    (
        75,
        "metadata_extracted_never_is_null",
        // `book.merged` of two never-extracted books recorded generation 0
        // (v64–v74) where the column's contract is NULL = never extracted, and
        // a replay of a merge logged before v64 now yields NULL as well. No
        // extractor ever wrote generation 0 (the first was 1), so a 0 can only
        // be that merge's: give it the contract's NULL unless the log holds a
        // generation-0 extraction after all.
        "UPDATE books SET metadata_extracted = NULL
          WHERE metadata_extracted = 0
            AND NOT EXISTS (SELECT 1 FROM domain_events
                             WHERE type = 'book.metadataExtracted'
                               AND json_extract(payload_json, '$.version') = 0);",
    ),
    (
        76,
        "no_blob_for_virtual_books",
        // A virtual book's `book.imported` carries `sourceBlobKey: ""` (it has
        // no file), and the projection registered that as a blob: a
        // `blob_objects` row with an empty key, no file and `sync_required`.
        // Full backup refused every library holding one ("registered blob is
        // unavailable") and sync looked for its bytes. apply.rs no longer
        // registers it; an empty key never names a real blob, so the rows
        // already there go (their sync state with them, by cascade).
        "DELETE FROM blob_objects WHERE key = '';",
    ),
    (
        77,
        "projection_rules_for_concurrent_book_edits",
        // Projections built before five apply rules changed (a filing into a
        // removed collection, a range written for a merged-away book, rows
        // written for a removed book, a merge of a removed record, a removal
        // of a merged-away record re-routed to the keeper) are
        // rebuilt at boot where they show the old outcome; see the hook in
        // `run_migrations_up_to`. The version itself retires checkpoints
        // that baked those outcomes in.
        "SELECT 1;",
    ),
    (
        78,
        "projection_local_layer",
        // This device's local layer on projection rows (`DIFF_SPECS` local
        // columns and local-only rows: the chat's rendered parts, display
        // order, failed-turn stubs, activity time), held while a replay
        // replaces the projections and put back on the rows it produces
        // (`local_layer.rs`). Empty between replays, except where one left
        // the projections stale (a bootstrap behind its own local writes):
        // then the rows the log will bring back wait here for the replay that
        // does. One row per held column; `value` has no affinity, so every
        // value comes back exactly as it was. Device-local: never synced,
        // checkpointed or restored from a backup.
        "CREATE TABLE IF NOT EXISTS projection_local_layer (
            table_name  TEXT NOT NULL,
            kind        TEXT NOT NULL CHECK (kind IN ('columns', 'row')),
            row_key     TEXT NOT NULL,
            column_name TEXT NOT NULL,
            value,
            PRIMARY KEY (table_name, kind, row_key, column_name)
         ) WITHOUT ROWID;",
    ),
    (
        79,
        "book_restored_voids_removal",
        // `book.restored` (a device the book was open on kept a book another
        // removed) voids the removals of its book before it. A build that
        // did not know the event applied those removals anyway; where the
        // log holds one, the projections are rebuilt at boot (the hook in
        // `run_migrations_up_to`). The version itself retires checkpoints
        // that baked the removal in.
        "SELECT 1;",
    ),
    (
        80,
        "book_questions_as_notes",
        // A book conversation reads as notes on the book: each question
        // belongs to the passage it carries or, without one, to the chapter
        // the reader was in (`aiMessage.appended.chapterHref`, logged since
        // this version; NULL on messages from before it). The reader's marks
        // on an answer's text (`aiMessage.marked` / `aiMessage.unmarked`) are
        // the conversation's, not the book's: they never join `annotations`,
        // and go with their message or a clear of the conversation.
        // `quote` with its `prefix` and `suffix` anchors the mark in the
        // answer's text, `start` is where the quote began there (a hint when
        // the same words occur more than once).
        // The column itself is added by `chat::add_question_chapters` (the
        // hook below), which also gives it the chapters already logged.
        "CREATE TABLE IF NOT EXISTS ai_message_marks (
            id              TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            message_id      TEXT NOT NULL,
            quote           TEXT NOT NULL,
            prefix          TEXT NOT NULL,
            suffix          TEXT NOT NULL,
            start           INTEGER NOT NULL,
            color           TEXT NOT NULL,
            created_at      TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS ix_ai_message_marks_conversation
            ON ai_message_marks (conversation_id, message_id);",
    ),
    (
        81,
        "answer_mark_styles_and_quotes",
        // The reader underlines words of an answer as well as highlighting
        // them (`aiMessage.marked.style`, `aiMessage.markChanged`), and a
        // question may quote words of a reply (`aiMessage.appended`, an
        // attachment of kind `quote`). The column is added by
        // `chat::add_answer_mark_style` (the hook below); where the log holds
        // marks or quotes an older build received and could not apply, the
        // projections are rebuilt at boot.
        "SELECT 1;",
    ),
    (
        82,
        "restored_backup_keeps_its_positions",
        // v72 and v74 settle rows on their logged events by walking the log
        // past a backup restored by v0.6.3–v0.6.10 (`backup.restored`), whose
        // rows are the last word on everything before it. So the upgrade put
        // a book back at the position the restore had replaced, and every
        // other device, replaying the log, kept the restored one. Where the
        // log holds such a restore, the projections are rebuilt at boot (the
        // hook in `run_migrations_up_to`).
        "SELECT 1;",
    ),
    (
        83,
        "book_storage_location",
        // Book files may live in a folder the reader chose instead of the
        // library's own `blobs/` (`book_storage.rs`). `blob_objects` stays as
        // it was: its `storage_uri` names the file inside the library, which
        // is what a backup and an older build compare. Where the file is on
        // this device is device state of its own:
        // - `book_roots`: every folder book files were ever kept in.
        // - `book_placements`: files that are in one of them. No row: the
        //   file is in `blobs/`.
        // - `book_leftovers`: copies a move, a deletion or a replacement left
        //   behind, removed once nothing reads them and their folder can be
        //   reached (`root_id` '' is `blobs/`).
        // - `book_storage`: where new book files go (NULL: `blobs/`).
        "CREATE TABLE IF NOT EXISTS book_roots (
            id         TEXT PRIMARY KEY,
            path       TEXT NOT NULL,
            created_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS book_placements (
            blob_key TEXT PRIMARY KEY,
            root_id  TEXT NOT NULL
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS ix_book_placements_root
            ON book_placements (root_id);
         CREATE TABLE IF NOT EXISTS book_leftovers (
            root_id  TEXT NOT NULL,
            blob_key TEXT NOT NULL,
            due_ms   INTEGER NOT NULL,
            PRIMARY KEY (root_id, blob_key)
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS book_storage (
            id      INTEGER PRIMARY KEY CHECK (id = 1),
            root_id TEXT,
            paused  INTEGER NOT NULL DEFAULT 0
         );",
    ),
    (
        84,
        "books_by_file",
        // An import first asks whether the file is already on the shelf (same
        // name and size). Without an index that read every book for each file
        // of a folder import.
        "CREATE INDEX IF NOT EXISTS ix_books_file ON books (file_name, file_size);",
    ),
    (
        85,
        "answers_name_their_question",
        // An answer names the question it is to (`aiMessage.appended.
        // questionId`), so that two devices asking in one conversation at the
        // same time do not end up with each other's answers. The column is
        // added by `chat::add_answered_questions` (the hook below).
        "SELECT 1;",
    ),
    (
        86,
        "books_finished_at",
        // The day a book was finished, which its colophon and the year's piles
        // of books tell. The hook below adds it and finds it for every book
        // already finished (`apply::recover_finished_days`).
        "SELECT 1;",
    ),
    (
        87,
        "synced_plugin_documents",
        // Plugin documents that follow the reader to every device. An event of
        // theirs an older build kept as dormant wakes by itself at start.
        include_str!("plugin_docs_v87.sql"),
    ),
    (
        88,
        "plugin_folders",
        // Folders the reader handed to a plugin, to keep files in
        // (`plugin_folders.rs`). Device state: never synced or backed up.
        "CREATE TABLE IF NOT EXISTS plugin_folders (
            id         TEXT PRIMARY KEY,
            plugin_id  TEXT NOT NULL,
            name       TEXT NOT NULL,
            location   TEXT NOT NULL,
            shown_path TEXT,
            created_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS ix_plugin_folders_plugin ON plugin_folders (plugin_id);",
    ),
];

/// Rebuild the annotation FTS index from the table. Required after any VACUUM
/// of the main database (implicit rowids may be renumbered, and the FTS rows
/// are keyed by rowid since v29); also the repair recipe for a corrupt index.
pub fn rebuild_annotations_fts(conn: &Connection) -> Result<(), CommandError> {
    conn.execute_batch(
        "DELETE FROM annotations_fts;
         INSERT INTO annotations_fts (rowid, id, book_id, type, text, content)
            SELECT rowid, id, book_id, type, ra_fts_segment(text), ra_fts_segment(COALESCE(content, ''))
            FROM annotations;",
    )?;
    Ok(())
}

/// The schema version a projection checkpoint is stamped with. Restoring one
/// is only sound when the derived tables' shapes match exactly, so a
/// checkpoint from a different version is ignored in favour of the log.
pub const SCHEMA_VERSION: i64 = 88;

/// The migration after which `materialize_legacy_covers` must run: the cover
/// projection columns exist, the inline data-URL column still does.
pub const COVER_PROJECTION_VERSION: i64 = 24;

/// The highest applied migration, or 0 for a database no migration touched.
pub fn schema_version(conn: &Connection) -> Result<i64, CommandError> {
    let tracked: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations')",
        [],
        |row| row.get(0),
    )?;
    if !tracked {
        return Ok(0);
    }
    Ok(conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )?)
}

/// A database a newer build migrated has tables and rules this build does not
/// know; reading or writing it could silently corrupt projections.
pub fn ensure_schema_supported(version: i64) -> Result<(), CommandError> {
    if version > SCHEMA_VERSION {
        return Err(CommandError::new(
            crate::error::CODE_STORE_SCHEMA_NEWER,
            format!(
                "library schema v{version} is newer than this build supports (v{SCHEMA_VERSION})"
            ),
        ));
    }
    Ok(())
}

/// Apply migrations newer than the highest recorded version, up to `max_version`
/// (`i64::MAX` in production; tests use lower caps to stage old databases).
pub fn run_migrations_up_to(conn: &mut Connection, max_version: i64) -> Result<(), CommandError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            name       TEXT NOT NULL,
            applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         );",
    )?;
    let current: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )?;
    ensure_schema_supported(current)?;
    for (version, name, sql) in MIGRATIONS {
        if *version > current && *version <= max_version {
            let tx = conn.transaction()?;
            tx.execute_batch(sql)?;
            // v53's own recovery is superseded: a database that still has to
            // pass it settles positions under the rule this build applies.
            // That rule reads the observation counters, so the settling runs
            // with v72, which adds them — in its own transaction, so an
            // upgrade interrupted between the two still settles. On a
            // database already past v54 it re-applies the logged
            // observations to positions that already reflect them: no change.
            if *version == 72 {
                // The rule keeps a day in a column v86 adds. It is lent here and
                // taken back, so that v86 adds it last in every library: a
                // backup is only accepted in this build's exact shape.
                let lent = super::reading_progress::add_finished_at(&tx)?;
                super::apply::recover_logged_progress(&tx)?;
                if lent {
                    tx.execute_batch("ALTER TABLE books DROP COLUMN finished_at;")?;
                }
            }
            if *version == 74 {
                super::apply::recover_logged_chat_rows(&tx)?;
            }
            if *version == 80 {
                super::chat::add_question_chapters(&tx)?;
            }
            if *version == 85 {
                super::chat::add_answered_questions(&tx)?;
            }
            if *version == 86 {
                super::reading_progress::add_finished_at(&tx)?;
                super::apply::recover_finished_days(&tx)?;
            }
            if *version == 87 {
                super::context_bundle_publication::watch_source_table(
                    &tx,
                    super::plugin_docs_sync::SYNCED_TABLE,
                )?;
            }
            if *version == 81 {
                super::chat::add_answer_mark_style(&tx)?;
                let unapplied: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM domain_events
                      WHERE type IN ('aiMessage.marked', 'aiMessage.markChanged')
                         OR (type = 'aiMessage.appended' AND EXISTS (
                                SELECT 1 FROM json_each(payload_json, '$.attachments')
                                 WHERE json_extract(value, '$.kind') = 'quote')))",
                    [],
                    |row| row.get(0),
                )?;
                if unapplied {
                    super::events::set_projections_stale_conn(&tx, true)?;
                }
            }
            if *version == 82 {
                let restored: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM domain_events WHERE type = 'backup.restored')",
                    [],
                    |row| row.get(0),
                )?;
                if restored {
                    super::events::set_projections_stale_conn(&tx, true)?;
                }
            }
            if *version == 36 {
                super::context_bundle_publication::install_source_clock(&tx)?;
            }
            if *version == 37 {
                super::context_bundle_publication::install_blob_source_clock(&tx)?;
            }
            if *version == 38 {
                // An older client could retain an unknown onboarding event.
                // Replay all decisions in order, not just its profile overwrite.
                tx.execute("UPDATE sync_profile SET projections_stale=1 WHERE log_complete=0 OR EXISTS(SELECT 1 FROM domain_events WHERE type='profile.onboarded')", [])?;
            }
            if *version == 33 {
                // Recover formerly ignored facts without rewriting unrelated
                // legacy projections. An incomplete bootstrap must finish replay.
                super::events::for_each_event_after(&tx, None, |event| {
                    if matches!(
                        event.event_type.as_str(),
                        "profile.updated" | "entity.resolved" | "entity.merged"
                    ) {
                        super::apply::apply_event(&tx, event)?;
                    }
                    Ok(())
                })?;
                tx.execute(
                    "UPDATE sync_profile SET projections_stale=1 WHERE log_complete=0",
                    [],
                )?;
            }
            if *version == 65 {
                // An older build stores events it cannot apply. Books' metadata,
                // tags, ratings (v64) and covers (v65) it received from a newer
                // device are replayed in log order by a full rebuild at boot.
                let unapplied: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM domain_events WHERE type IN (
                        'book.metadataExtracted', 'book.metadataProvided', 'book.tagsChanged',
                        'tag.renamed', 'tag.removed', 'book.rated',
                        'book.coverChosen', 'book.coverProvided'))",
                    [],
                    |row| row.get(0),
                )?;
                if unapplied {
                    super::events::set_projections_stale_conn(&tx, true)?;
                }
            }
            if *version == 66 {
                let unapplied: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM domain_events WHERE type = 'book.spoilerProtectionSet')",
                    [],
                    |row| row.get(0),
                )?;
                if unapplied {
                    super::events::set_projections_stale_conn(&tx, true)?;
                }
            }
            if *version == 67 {
                // Reminders an older build received from a newer device were
                // logged but not projected; a rebuild at boot replays them.
                let unapplied: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM domain_events WHERE type LIKE 'reminder.%')",
                    [],
                    |row| row.get(0),
                )?;
                if unapplied {
                    super::events::set_projections_stale_conn(&tx, true)?;
                }
            }
            if *version == 77 {
                // The outcomes the earlier rules left: a book filed in a
                // collection that no longer exists, rows of a book that no
                // longer exists, a reminder linking one, an annotation whose
                // source range names another book, a merge the log orders
                // after the removal of either record (it took the merged
                // record with a removed keeper, or re-homed onto the keeper
                // what was written for a removed one), and a removal of a
                // record a merge had already folded away (it was re-routed
                // and removed the keeper). Events those rules
                // left dormant (a tagging past the limit, a range for a
                // merged-away book) wake by themselves (`dormant::settle_in`).
                let outdated: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM books b WHERE b.collection_id IS NOT NULL
                                AND NOT EXISTS (SELECT 1 FROM collections c WHERE c.id = b.collection_id))
                         OR EXISTS(SELECT 1 FROM annotations WHERE book_id NOT IN (SELECT id FROM books))
                         OR EXISTS(SELECT 1 FROM bookmarks WHERE book_id NOT IN (SELECT id FROM books))
                         OR EXISTS(SELECT 1 FROM book_tags WHERE book_id NOT IN (SELECT id FROM books))
                         OR EXISTS(SELECT 1 FROM book_metadata WHERE book_id NOT IN (SELECT id FROM books))
                         OR EXISTS(SELECT 1 FROM chapter_digests WHERE book_id NOT IN (SELECT id FROM books))
                         OR EXISTS(SELECT 1 FROM reminders WHERE book_id IS NOT NULL
                                AND book_id NOT IN (SELECT id FROM books))
                         OR EXISTS(SELECT 1 FROM annotations WHERE range_json IS NOT NULL
                                AND json_extract(range_json, '$.bookId') IS NOT book_id)
                         OR EXISTS(SELECT 1 FROM domain_events m JOIN domain_events r
                                ON r.type = 'book.removed'
                             WHERE m.type = 'book.merged'
                               AND (json_extract(r.payload_json, '$.bookId')
                                        = json_extract(m.payload_json, '$.mergedId')
                                    OR (json_extract(r.payload_json, '$.bookId')
                                            = json_extract(m.payload_json, '$.keepId')
                                        AND (r.hlc_wall_ms, r.hlc_counter, r.hlc_device)
                                            < (m.hlc_wall_ms, m.hlc_counter, m.hlc_device))))",
                    [],
                    |row| row.get(0),
                )?;
                if outdated {
                    super::events::set_projections_stale_conn(&tx, true)?;
                }
            }
            if *version == 79 {
                let restored: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM domain_events WHERE type = 'book.restored')",
                    [],
                    |row| row.get(0),
                )?;
                if restored {
                    super::events::set_projections_stale_conn(&tx, true)?;
                }
            }
            if *version == 35 {
                // Older clients may already have stored unknown bundle events.
                super::events::for_each_event_after(&tx, None, |event| {
                    if event.event_type == "context.bundlePublished" {
                        super::apply::apply_event(&tx, event)?;
                    }
                    Ok(())
                })?;
                tx.execute(
                    "UPDATE sync_profile SET projections_stale=1 WHERE log_complete=0",
                    [],
                )?;
            }
            tx.execute(
                "INSERT INTO schema_migrations (version, name) VALUES (?1, ?2)",
                params![version, name],
            )?;
            tx.commit()?;
        }
    }
    Ok(())
}

pub fn run_migrations(conn: &mut Connection) -> Result<(), CommandError> {
    run_migrations_up_to(conn, i64::MAX)
}

/// Connection baseline, applied to EVERY connection at open (none of these
/// persist in the database file):
///   - WAL: readers don't block the writer; a multi-MB blob-era import no
///     longer wrote double through a rollback journal.
///   - synchronous=NORMAL: the safe pairing with WAL (durable at checkpoint).
///   - busy_timeout: a second process (or a checkpoint) briefly holding the
///     lock waits instead of failing with SQLITE_BUSY.
///   - foreign_keys: per-connection flag; the schema's FKs are inert without it.
pub fn apply_connection_pragmas(conn: &Connection) -> Result<(), CommandError> {
    // journal_mode returns the resulting mode as a row, so query it.
    conn.query_row("PRAGMA journal_mode = WAL", [], |row| {
        row.get::<_, String>(0)
    })?;
    Ok(conn.execute_batch(
        "PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;",
    )?)
}

// --- FTS segmentation (CJK bigrams + word tokens) -----------------------------

/// CJK scripts that unicode61 cannot segment into words: Han (+ extensions),
/// kana, hangul. Everything else goes through the plain word path.
fn is_cjk(c: char) -> bool {
    matches!(u32::from(c),
        0x3400..=0x4DBF   // CJK ext A
        | 0x4E00..=0x9FFF // CJK unified
        | 0xF900..=0xFAFF // CJK compat
        | 0x20000..=0x2FA1F // CJK ext B..F + compat supplement
        | 0x3040..=0x30FF // hiragana + katakana
        | 0x31F0..=0x31FF // katakana phonetic extensions
        | 0xAC00..=0xD7AF // hangul syllables
        | 0x1100..=0x11FF // hangul jamo
    )
}

/// Emit a CJK run as overlapping bigrams ("养成好习惯" → 养成/成好/好习/习惯);
/// a lone char stays a single token so 1-char runs remain searchable.
fn flush_cjk_run(tokens: &mut Vec<String>, run: &mut Vec<char>) {
    match run.len() {
        0 => {}
        1 => tokens.push(run[0].to_string()),
        n => {
            for i in 0..n - 1 {
                tokens.push(run[i..i + 2].iter().collect());
            }
        }
    }
    run.clear();
}

/// Split text into FTS tokens: CJK runs become overlapping bigrams, other
/// alphanumeric runs stay whole words, everything else separates. unicode61
/// then tokenizes the emitted stream verbatim (plus its own case/diacritic
/// folding), so bigrams land as consecutive tokens — which is what lets the
/// query side use phrase matches for longer CJK spans.
fn fts_tokens(text: &str) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    let mut cjk_run: Vec<char> = Vec::new();
    let mut word = String::new();
    for c in text.chars() {
        if is_cjk(c) {
            if !word.is_empty() {
                tokens.push(std::mem::take(&mut word));
            }
            cjk_run.push(c);
        } else if c.is_alphanumeric() {
            flush_cjk_run(&mut tokens, &mut cjk_run);
            word.push(c);
        } else {
            if !word.is_empty() {
                tokens.push(std::mem::take(&mut word));
            }
            flush_cjk_run(&mut tokens, &mut cjk_run);
        }
    }
    if !word.is_empty() {
        tokens.push(word);
    }
    flush_cjk_run(&mut tokens, &mut cjk_run);
    tokens
}

/// The `ra_fts_segment` SQL function body: index-side segmentation.
pub fn fts_segment(text: &str) -> String {
    fts_tokens(text).join(" ")
}

/// Build an fts5 MATCH expression from a user query, mirroring the index-side
/// segmentation. Each CJK run becomes a quoted PHRASE of its bigrams (they are
/// consecutive tokens in the index); each word / lone CJK char becomes a quoted
/// prefix token (`"hab"*` matches "habits", `"习"*` matches the bigram 习惯).
/// Quoting every token also neutralizes fts5 operators (AND/OR/NEAR/parens) in
/// user input. Returns None when the query has no indexable tokens.
pub fn fts_match_expr(query: &str) -> Option<String> {
    let parts = fts_query_parts(query);
    if parts.is_empty() {
        None
    } else {
        Some(
            parts
                .into_iter()
                .map(|part| part.expr)
                .collect::<Vec<_>>()
                .join(" "),
        ) // implicit AND
    }
}

/// One query term as an fts5 expression, and whether it alone is specific
/// enough to select a memory (a word of 4+ characters or a CJK phrase of 2+).
struct FtsQueryPart {
    expr: String,
    distinctive: bool,
}

fn fts_query_parts(query: &str) -> Vec<FtsQueryPart> {
    fn quote(token: &str) -> String {
        format!("\"{}\"", token.replace('"', "\"\""))
    }
    fn flush_word(parts: &mut Vec<FtsQueryPart>, word: &mut String) {
        if !word.is_empty() {
            parts.push(FtsQueryPart {
                expr: format!("{}*", quote(word)),
                distinctive: word.chars().count() >= 4,
            });
            word.clear();
        }
    }
    fn flush_cjk(parts: &mut Vec<FtsQueryPart>, run: &mut Vec<char>) {
        let mut bigrams: Vec<String> = Vec::new();
        flush_cjk_run(&mut bigrams, run);
        match bigrams.as_slice() {
            [] => {}
            // Lone CJK char: prefix-match so it still hits bigram tokens.
            [only] if only.chars().count() == 1 => parts.push(FtsQueryPart {
                expr: format!("{}*", quote(only)),
                distinctive: false,
            }),
            _ => parts.push(FtsQueryPart {
                expr: quote(&bigrams.join(" ")),
                distinctive: true,
            }),
        }
    }

    let mut parts: Vec<FtsQueryPart> = Vec::new();
    let mut cjk_run: Vec<char> = Vec::new();
    let mut word = String::new();
    for c in query.chars() {
        if is_cjk(c) {
            flush_word(&mut parts, &mut word);
            cjk_run.push(c);
        } else if c.is_alphanumeric() {
            flush_cjk(&mut parts, &mut cjk_run);
            word.push(c);
        } else {
            flush_word(&mut parts, &mut word);
            flush_cjk(&mut parts, &mut cjk_run);
        }
    }
    flush_word(&mut parts, &mut word);
    flush_cjk(&mut parts, &mut cjk_run);
    parts
}

/// The memory-retrieval match: a memory holds every term of the query, or any
/// one distinctive term, so a descriptive agent query ("programming language
/// preference") still finds a memory that names only part of it. The shared
/// cases in `packages/core/src/memory-query-cases.json` pin the TypeScript
/// mirror (`matchesMemoryQuery`) to this rule.
pub fn memory_match_expr(query: &str) -> Option<String> {
    let parts = fts_query_parts(query);
    if parts.is_empty() {
        return None;
    }
    let all = parts
        .iter()
        .map(|part| part.expr.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let mut alternatives = vec![format!("({all})")];
    alternatives.extend(
        parts
            .iter()
            .filter(|part| part.distinctive)
            .map(|part| part.expr.clone()),
    );
    Some(alternatives.join(" OR "))
}

/// Register app SQL functions on a connection. Must run BEFORE migrations
/// (v4's initial populate and the FTS triggers call `ra_fts_segment`).
pub fn register_sql_functions(conn: &Connection) -> Result<(), CommandError> {
    conn.create_scalar_function(
        "ra_progress_compare",
        2,
        rusqlite::functions::FunctionFlags::SQLITE_UTF8
            | rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            let parse = |index| -> rusqlite::Result<Value> {
                let text: Option<String> = ctx.get(index)?;
                text.map(|text| {
                    serde_json::from_str(&text)
                        .map_err(|error| rusqlite::Error::UserFunctionError(Box::new(error)))
                })
                .transpose()
                .map(|value| value.unwrap_or(Value::Null))
            };
            Ok(super::reading_progress::compare(&parse(0)?, &parse(1)?) as i32)
        },
    )?;
    use rusqlite::functions::FunctionFlags;
    super::plugin_document_search::register(conn)?;
    conn.create_scalar_function(
        "ra_fts_segment",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            // Index whatever the row holds: SQLite keeps invalid UTF-8 or a blob
            // in a TEXT column, and a trigger must not fail the write for it.
            use rusqlite::types::ValueRef;
            let text = match ctx.get_raw(0) {
                ValueRef::Text(bytes) | ValueRef::Blob(bytes) => {
                    String::from_utf8_lossy(bytes).into_owned()
                }
                ValueRef::Integer(value) => value.to_string(),
                ValueRef::Real(value) => value.to_string(),
                ValueRef::Null => String::new(),
            };
            Ok(fts_segment(&text))
        },
    )?;
    conn.create_scalar_function(
        "ra_memory_content_key",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            // Like ra_fts_segment: key whatever the row holds rather than fail the write.
            use rusqlite::types::ValueRef;
            let text = match ctx.get_raw(0) {
                ValueRef::Text(bytes) | ValueRef::Blob(bytes) => {
                    String::from_utf8_lossy(bytes).into_owned()
                }
                ValueRef::Integer(value) => value.to_string(),
                ValueRef::Real(value) => value.to_string(),
                ValueRef::Null => String::new(),
            };
            Ok(super::memories::memory_content_key(&text))
        },
    )?;
    Ok(())
}

// ── Factory reset ────────────────────────────────────────────────────────────

/// Every user-data table, resolved by introspection so a future migration's
/// new table is wiped without anyone remembering to update a list here.
/// Skipped: SQLite internals, `schema_migrations` (the schema itself is not
/// user data), and virtual-table shadow tables — wiping a shadow directly
/// corrupts its FTS index, while `DELETE FROM <vtab>` clears them properly.
fn wipeable_tables(conn: &Connection) -> Result<Vec<String>, CommandError> {
    let mut stmt = conn.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'")?;
    let rows: Vec<(String, Option<String>)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let virtual_tables: Vec<String> = rows
        .iter()
        .filter(|(_, sql)| {
            sql.as_deref().is_some_and(|s| {
                s.trim_start()
                    .to_uppercase()
                    .starts_with("CREATE VIRTUAL TABLE")
            })
        })
        .map(|(name, _)| name.clone())
        .collect();
    Ok(rows
        .into_iter()
        .map(|(name, _)| name)
        .filter(|name| {
            !name.starts_with("sqlite_")
                && name != "schema_migrations"
                && !virtual_tables
                    .iter()
                    .any(|vt| name != vt && name.starts_with(&format!("{vt}_")))
        })
        .collect())
}

pub fn wipe_all_data_inner(conn: &mut Connection, data_dir: &Path) -> Result<(), CommandError> {
    let mut tables = wipeable_tables(conn)?;
    // Deleting books produces cleanup intents; wipe those after their producer,
    // regardless of sqlite_master enumeration order.
    tables.sort_by_key(|table| {
        if table == "context_bundle_source_clock" {
            2
        } else if table == "book_removal_cleanup"
            || table == "user_font_removal_cleanup"
            || table == "plugin_document_generations"
        {
            1
        } else {
            0
        }
    });
    tables.retain(|table| !super::book_storage::KEPT_BY_WIPE.contains(&table.as_str()));
    let tx = conn.transaction()?;
    super::book_storage::abandon_all(&tx)?;
    // FK order problems are sidestepped wholesale: defer enforcement to commit,
    // by which point every referencing row is gone too.
    tx.execute_batch("PRAGMA defer_foreign_keys = ON;")?;
    for table in &tables {
        tx.execute(&format!("DELETE FROM \"{table}\""), [])
            .map_err(|e| format!("wiping {table}: {e}"))?;
    }
    super::capability_changes::reset_after_wipe(&tx)?;
    ensure_local_device(&tx)?;
    // Commit anti-import flags with the deletion itself. A crash or filesystem
    // failure must never let the next WebView resurrect legacy user data.
    for key in [
        "read-aware-migrated-v1",
        "read-aware-migrated-memories-v1",
        "read-aware-wipe-pending",
        "read-aware-wipe-webview-pending",
    ] {
        tx.execute("INSERT INTO app_kv(key,value_json,updated_at) VALUES(?1,'1',strftime('%Y-%m-%dT%H:%M:%fZ','now'))", [key])?;
    }
    tx.commit()?;
    let mut finish = || -> Result<(), CommandError> {
        conn.execute_batch("VACUUM;")?;
        let blobs_dir = data_dir.join("blobs");
        if blobs_dir.exists() {
            std::fs::remove_dir_all(&blobs_dir)
                .map_err(|e| CommandError::context("removing blobs", e))?;
        }
        super::book_storage::sweep_leftovers(conn, data_dir, true)?;
        let text_dir = crate::book_text::directory(data_dir);
        if text_dir.exists() {
            std::fs::remove_dir_all(&text_dir)
                .map_err(|e| CommandError::context("removing derived book text", e))?;
        }
        let key_file = data_dir.join("secret.key");
        if key_file.exists() {
            std::fs::remove_file(&key_file)
                .map_err(|e| CommandError::context("removing secret key", e))?;
        }
        // The app_kv cleanup fires the source-table DELETE trigger and can
        // recreate the clock after the wipe deleted it. Keep that cleanup and
        // the final retirement in one transaction: if retirement or commit
        // fails, rollback preserves the pending marker for restart recovery.
        let cleanup_tx = conn.transaction()?;
        cleanup_tx.execute("DELETE FROM app_kv WHERE key='read-aware-wipe-pending'", [])?;
        super::context_bundle_publication::retire_source_clock(&cleanup_tx)?;
        cleanup_tx.commit()?;
        Ok(())
    };
    finish().map_err(|error| {
        CommandError::context_coded(
            "data/wipe-incomplete",
            "Local records cleared; cleanup remains pending",
            error,
        )
    })
}

-- Plugin documents that follow the reader to every device: a projection of
-- `pluginDocument.put` / `pluginDocument.removed` (plugin_docs_sync.rs), with
-- the shape of `plugin_documents`, whose rows never leave the device.
CREATE TABLE IF NOT EXISTS synced_plugin_documents (
    plugin_id  TEXT NOT NULL,
    collection TEXT NOT NULL,
    id         TEXT NOT NULL,
    json       TEXT NOT NULL,
    book_id    TEXT,
    anchor     TEXT,
    updated_at TEXT NOT NULL,
    revision   TEXT NOT NULL,
    PRIMARY KEY (plugin_id, collection, id)
);
CREATE INDEX IF NOT EXISTS ix_synced_plugin_documents_page
    ON synced_plugin_documents (plugin_id, collection, updated_at, id);
CREATE INDEX IF NOT EXISTS ix_synced_plugin_documents_book_page
    ON synced_plugin_documents (plugin_id, collection, book_id, updated_at, id);

-- Which collections of the plugins on this device are synced, as their
-- manifests declare: the table a collection's reads and writes go to.
CREATE TABLE IF NOT EXISTS plugin_synced_collections (
    plugin_id  TEXT NOT NULL,
    collection TEXT NOT NULL,
    PRIMARY KEY (plugin_id, collection)
) WITHOUT ROWID;

-- Page cursors end when a collection changes, as for local documents.
CREATE TRIGGER IF NOT EXISTS synced_plugin_documents_insert_generation AFTER INSERT ON synced_plugin_documents BEGIN
    INSERT INTO plugin_document_generations VALUES (new.plugin_id, new.collection, lower(hex(randomblob(16))))
    ON CONFLICT(plugin_id, collection) DO UPDATE SET generation = excluded.generation;
END;
CREATE TRIGGER IF NOT EXISTS synced_plugin_documents_update_generation AFTER UPDATE ON synced_plugin_documents BEGIN
    INSERT INTO plugin_document_generations VALUES (new.plugin_id, new.collection, lower(hex(randomblob(16))))
    ON CONFLICT(plugin_id, collection) DO UPDATE SET generation = excluded.generation;
END;
CREATE TRIGGER IF NOT EXISTS synced_plugin_documents_delete_generation AFTER DELETE ON synced_plugin_documents BEGIN
    INSERT INTO plugin_document_generations VALUES (old.plugin_id, old.collection, lower(hex(randomblob(16))))
    ON CONFLICT(plugin_id, collection) DO UPDATE SET generation = excluded.generation;
END;

-- The change feed names each document once, when its event is logged. A
-- trigger on the projection would name every document again at each replay.
CREATE TRIGGER IF NOT EXISTS capability_change_synced_document AFTER INSERT ON domain_events
WHEN NEW.type IN ('pluginDocument.put', 'pluginDocument.removed') BEGIN
    INSERT INTO capability_changes(kind,operation,entity_id,book_id,plugin_id,detail)
    SELECT 'document','removed-from-book',d.id,d.book_id,d.plugin_id,d.collection
      FROM synced_plugin_documents d
     WHERE NEW.type = 'pluginDocument.put'
       AND d.plugin_id = json_extract(NEW.payload_json,'$.pluginId')
       AND d.collection = json_extract(NEW.payload_json,'$.collection')
       AND d.id = json_extract(NEW.payload_json,'$.id')
       AND d.book_id IS NOT json_extract(NEW.payload_json,'$.bookId');
    INSERT INTO capability_changes(kind,operation,entity_id,book_id,plugin_id,detail)
    VALUES('document',
        CASE NEW.type WHEN 'pluginDocument.put' THEN 'put' ELSE 'delete' END,
        json_extract(NEW.payload_json,'$.id'),
        COALESCE(json_extract(NEW.payload_json,'$.bookId'),
            (SELECT d.book_id FROM synced_plugin_documents d
              WHERE NEW.type = 'pluginDocument.removed'
                AND d.plugin_id = json_extract(NEW.payload_json,'$.pluginId')
                AND d.collection = json_extract(NEW.payload_json,'$.collection')
                AND d.id = json_extract(NEW.payload_json,'$.id'))),
        json_extract(NEW.payload_json,'$.pluginId'),
        json_extract(NEW.payload_json,'$.collection'));
END;

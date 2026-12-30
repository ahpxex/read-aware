//! Blob transfer as the webview does it: whole, in ranges, in chunks, and the
//! resumable sync download.
use crate::test_shell::{file_count, Carrier, Shell, CARRIERS};
use base64::Engine as _;
use serde_json::{json, Value};

fn base64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn blob(shell: &Shell, key: &str) -> Vec<u8> {
    shell.bytes("get_blob", json!({ "key": key })).unwrap()
}

#[test]
fn a_blob_is_stored_whole_and_read_whole_or_in_part() {
    for carrier in CARRIERS {
        let shell = Shell::new();
        let bytes: Vec<u8> = (0..=255).collect();
        let headers = [("x-blob-key", "misc:one"), ("x-blob-mime", "image/png")];
        let stored = shell.send(carrier, "put_blob", &headers, &bytes).unwrap();
        assert_eq!(stored["byteSize"], 256);
        assert_eq!(blob(&shell, "misc:one"), bytes, "{carrier:?}");
        let info = |key: &str| shell.call("get_blob_info", json!({ "key": key })).unwrap();
        assert_eq!(info("misc:one")["mimeType"], "image/png");
        assert_eq!(info("misc:one")["sha256"], stored["sha256"]);
        let range = |offset: u64, length: u64| {
            let args = json!({ "key": "misc:one", "offset": offset, "length": length });
            shell.bytes("get_blob_range", args).unwrap()
        };
        assert_eq!(range(250, 4), [250, 251, 252, 253]);
        assert_eq!(range(250, 100), [250, 251, 252, 253, 254, 255]);
        assert_eq!(range(256, 1), b"");
        assert_eq!(range(0, 0), b"");
        // Of a content the caller names, and of no other.
        let range_of = |sha256: &Value| {
            let args = json!({ "key": "misc:one", "offset": 250, "length": 4, "sha256": sha256 });
            shell.bytes("get_blob_range", args).unwrap()
        };
        assert_eq!(range_of(&stored["sha256"]), [250, 251, 252, 253]);
        assert_eq!(range_of(&json!("0".repeat(64))), b"");
        // Absent is an empty body, which no stored blob is.
        assert_eq!(blob(&shell, "misc:none"), b"");
        assert_eq!(info("misc:none"), Value::Null);

        shell
            .call("delete_blob", json!({ "key": "misc:one" }))
            .unwrap();
        assert_eq!(blob(&shell, "misc:one"), b"");
        let unnamed = shell.send(carrier, "put_blob", &[], &bytes).unwrap_err();
        assert!(unnamed.message.contains("x-blob-key"), "{unnamed:?}");
    }
}

#[test]
fn a_body_that_is_no_bytes_is_refused() {
    let shell = Shell::new();
    let send = |body: Value| shell.json_body("put_blob", &[("x-blob-key", "misc:one")], body);
    for body in [
        json!({ "a": 1 }),
        json!([1, 256]),
        json!([-1]),
        json!("text"),
    ] {
        let failure = send(body.clone()).unwrap_err();
        assert!(
            failure.message.contains("put_blob: unsupported JSON body"),
            "{body}: {failure:?}"
        );
    }
    assert_eq!(blob(&shell, "misc:one"), b"");
}

#[test]
fn a_large_blob_is_read_in_chunks_of_one_opening() {
    let shell = Shell::new();
    let headers = [("x-blob-key", "misc:one")];
    let put = |bytes: &[u8]| {
        shell
            .send(Carrier::Desktop, "put_blob", &headers, bytes)
            .unwrap()
    };
    put(b"0123456789");
    let open = |key: &str| shell.call("blob_read_open", json!({ "key": key })).unwrap();
    let chunk = |offset: u64, length: u64| {
        let args = json!({ "key": "misc:one", "offset": offset, "length": length });
        shell.bytes("blob_read_chunk", args)
    };
    assert_eq!(open("misc:none"), 0);
    assert!(chunk(0, 1).is_err(), "nothing is open");
    let none = json!({ "key": "misc:none", "offset": 0, "length": 1 });
    assert!(
        shell.bytes("blob_read_chunk", none).is_err(),
        "a key that names nothing opened nothing"
    );
    assert_eq!(open("misc:one"), 10);
    // A write in between must not splice two versions into one download.
    put(b"abcdefghij");
    assert_eq!(chunk(0, 4).unwrap(), b"0123");
    assert_eq!(chunk(8, 4).unwrap(), b"89");
    assert_eq!(chunk(10, 4).unwrap(), b"");
    assert_eq!(chunk(1, u64::from(u32::MAX)).unwrap(), b"123456789");
    shell
        .call("blob_read_close", json!({ "key": "misc:one" }))
        .unwrap();
    assert!(chunk(0, 4).is_err());
}

#[test]
fn a_large_blob_is_written_in_chunks_and_exists_only_once_committed() {
    for carrier in CARRIERS {
        let shell = Shell::new();
        let headers = [("x-blob-key", "misc:one")];
        let key = json!({ "key": "misc:one" });
        let raw = |bytes: &[u8]| shell.send(carrier, "blob_write_chunk_raw", &headers, bytes);
        let encoded = |chunk: &str| {
            shell.call(
                "blob_write_chunk",
                json!({ "key": "misc:one", "chunkBase64": chunk }),
            )
        };
        let commit = || {
            shell.call(
                "blob_write_commit",
                json!({ "key": "misc:one", "mimeType": "text/plain" }),
            )
        };
        assert!(raw(b"early").is_err());
        assert!(encoded(&base64(b"early")).is_err());
        assert!(commit().is_err());

        shell.call("blob_write_open", key.clone()).unwrap();
        raw(b"hello ").unwrap();
        encoded(&base64(b"world")).unwrap();
        assert!(encoded("not base64!").is_err());
        assert_eq!(blob(&shell, "misc:one"), b"");
        assert_eq!(commit().unwrap()["byteSize"], 11);
        assert_eq!(blob(&shell, "misc:one"), b"hello world");
        assert!(commit().is_err(), "a commit ends the upload");

        // Opening again starts over; aborting leaves what was there.
        shell.call("blob_write_open", key.clone()).unwrap();
        raw(b"dropped").unwrap();
        shell.call("blob_write_open", key.clone()).unwrap();
        raw(b"aborted").unwrap();
        shell.call("blob_write_abort", key.clone()).unwrap();
        assert!(commit().is_err());
        assert_eq!(blob(&shell, "misc:one"), b"hello world");
        let unnamed = shell.send(carrier, "blob_write_chunk_raw", &[], b"x");
        assert!(unnamed.is_err());
    }
}

#[test]
fn a_download_resumes_where_it_stopped_and_lands_when_complete() {
    for carrier in CARRIERS {
        let shell = Shell::new();
        let staged = shell.data_dir().join("blob-downloads");
        let open = |version: &str| {
            shell
                .call(
                    "blob_download_open",
                    json!({ "key": "misc:one", "partCount": 2, "version": version }),
                )
                .unwrap()
        };
        let raw = |token: &Value, bytes: &[u8]| {
            let headers = [
                ("x-blob-key", "misc:one"),
                ("x-blob-download-token", token.as_str().unwrap()),
            ];
            shell.send(carrier, "blob_download_append_raw", &headers, bytes)
        };
        let encoded = |token: &Value, chunk: &str| {
            shell.call(
                "blob_download_append",
                json!({ "key": "misc:one", "token": token, "chunkBase64": chunk }),
            )
        };
        let seal = |token: &Value, index: u32| {
            shell.call(
                "blob_download_seal_part",
                json!({ "key": "misc:one", "token": token, "index": index }),
            )
        };
        let commit = |token: &Value| {
            let basis = shell.call("blob_download_basis", json!({})).unwrap();
            shell.call(
                "blob_download_commit",
                json!({ "key": "misc:one", "token": token, "mimeType": null, "basis": basis }),
            )
        };
        let first = open("v1");
        assert_eq!(first["nextPart"], 0);
        raw(&first["token"], b"part one, ").unwrap();
        seal(&first["token"], 0).unwrap();
        raw(&first["token"], b"half of part t").unwrap();

        // The app was closed; the unsealed tail is not part of the file.
        let second = open("v1");
        assert_eq!(second["nextPart"], 1);
        assert!(raw(&first["token"], b"stale").is_err());
        assert!(encoded(&second["token"], "not base64!").is_err());
        encoded(&second["token"], &base64(b"part two")).unwrap();
        seal(&second["token"], 1).unwrap();
        commit(&second["token"]).unwrap();
        assert_eq!(blob(&shell, "misc:one"), b"part one, part two");
        assert_eq!(file_count(&staged), 0);

        // Another version of the blob starts from nothing, and can be dropped.
        // (With its file here, there would be nothing to download.)
        shell
            .call("delete_blob", json!({ "key": "misc:one" }))
            .unwrap();
        let third = open("v1");
        raw(&third["token"], b"one").unwrap();
        seal(&third["token"], 0).unwrap();
        let other = open("v2");
        assert_eq!(other["nextPart"], 0);
        // Committed with a part missing, it is given up rather than kept.
        raw(&other["token"], b"one").unwrap();
        seal(&other["token"], 0).unwrap();
        assert!(commit(&other["token"]).is_err());
        assert_eq!(open("v2")["nextPart"], 0);
        assert!(blob(&shell, "misc:one").is_empty());
        shell
            .call("blob_download_discard", json!({ "key": "misc:one" }))
            .unwrap();
        assert_eq!(file_count(&staged), 0);
        for headers in [
            &[("x-blob-key", "misc:one")][..],
            &[("x-blob-download-token", "t")],
        ] {
            let failure = shell
                .send(carrier, "blob_download_append_raw", headers, b"x")
                .unwrap_err();
            assert!(failure.message.contains("header"), "{failure:?}");
        }
    }
}

//! Android: a folder is a document tree the system lets the app keep
//! (`PluginFolders.kt`), reached through the activity. A document cannot be
//! replaced in one step, so a write has every byte ready before it begins.
use super::{changed, folder_path, unavailable, Chosen, FolderFiles};
use crate::android_jni::{take_failure, with_activity};
use crate::error::{CommandError, CODE_FS_PERMISSION};
use crate::resources::directories::{child_path, over_scan_budget, Entry};
use jni::objects::{JObject, JString, JValue};
use jni::JNIEnv;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::fd::FromRawFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::Duration;

/// How often to look whether the reader has chosen. The picker is another
/// app's screen: nothing tells this side when it closes but the activity.
const LOOK_AGAIN: Duration = Duration::from_millis(150);
static NEXT: AtomicI32 = AtomicI32::new(1);

fn failed(message: String) -> CommandError {
    if message.contains("NameTaken") {
        changed(&message)
    } else if message.contains("SecurityException") {
        CommandError::new(CODE_FS_PERMISSION, message)
    } else if message.contains("FileNotFoundException") {
        unavailable(message)
    } else {
        CommandError::internal(message)
    }
}

/// Calls one of the activity's `pluginFolder…` methods and reads its answer.
fn activity<T>(
    name: &str,
    texts: &[&str],
    call: impl FnOnce(&mut JNIEnv, &JObject, &[JValue]) -> jni::errors::Result<T>,
) -> Result<T, CommandError> {
    with_activity(|env, activity| {
        let answer = (|| {
            let strings = texts
                .iter()
                .map(|text| env.new_string(text))
                .collect::<Result<Vec<_>, _>>()?;
            let values: Vec<JValue> = strings.iter().map(|text| JValue::Object(text)).collect();
            call(env, activity, &values)
        })();
        Some(answer.map_err(|error| failed(format!("{name}: {}", take_failure(env, error)))))
    })
    .unwrap_or_else(|| {
        Err(CommandError::internal(
            "the Android activity is not reachable",
        ))
    })
}

fn text(env: &mut JNIEnv, value: JObject) -> jni::errors::Result<Option<String>> {
    if value.is_null() {
        return Ok(None);
    }
    let value = JString::from(value);
    let text = env.get_string(&value)?.into();
    Ok(Some(text))
}

#[derive(serde::Deserialize)]
struct Pick {
    generation: i32,
    tree: Option<String>,
    name: Option<String>,
    error: Option<String>,
}

pub(super) async fn pick() -> Result<Option<Chosen>, CommandError> {
    let generation = NEXT.fetch_add(1, Ordering::Relaxed);
    activity("startPluginFolderPick", &[], |env, activity, _| {
        env.call_method(
            activity,
            "startPluginFolderPick",
            "(I)V",
            &[JValue::Int(generation)],
        )?
        .v()
    })?;
    loop {
        tokio::time::sleep(LOOK_AGAIN).await;
        // A newer pick took this one's place.
        if NEXT.load(Ordering::Relaxed) != generation.wrapping_add(1) {
            return Ok(None);
        }
        let parked = activity("takePluginFolderPick", &[], |env, activity, _| {
            let value = env
                .call_method(
                    activity,
                    "takePluginFolderPick",
                    "()Ljava/lang/String;",
                    &[],
                )?
                .l()?;
            text(env, value)
        })?;
        let Some(parked) = parked else { continue };
        let pick: Pick = serde_json::from_str(&parked)?;
        if pick.generation != generation {
            continue;
        }
        return match (pick.error, pick.tree) {
            (Some(error), _) => Err(failed(error)),
            (None, Some(location)) => Ok(Some(Chosen {
                name: pick.name.unwrap_or_else(|| location.clone()),
                location,
                shown_path: None,
            })),
            (None, None) => Ok(None),
        };
    }
}

pub(super) fn give_up(tree: &str) {
    let given = activity("pluginFolderGiveUp", &[tree], |env, activity, values| {
        env.call_method(
            activity,
            "pluginFolderGiveUp",
            "(Ljava/lang/String;)V",
            values,
        )?
        .v()
    });
    if let Err(error) = given {
        // The record is gone either way; the system lists the leftover permission.
        log::warn!("the permission to a plugin's folder was not given back: {error}");
    }
}

pub(super) struct Tree {
    tree: String,
    /// Where a file waits whole before it is written: the app's private cache.
    staging: PathBuf,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    name: String,
    directory: bool,
    size: Option<u64>,
    modified_at: Option<i64>,
}
#[derive(serde::Deserialize)]
struct Listing {
    entries: Vec<Listed>,
    over: bool,
}

/// The descriptor a `pluginFolder…` method opened, as a file; none for -1.
fn opened(descriptor: i32) -> Option<File> {
    // SAFETY: `detachFd` gave the descriptor to this side alone.
    (descriptor >= 0).then(|| unsafe { File::from_raw_fd(descriptor) })
}

impl Tree {
    pub(super) fn open(tree: &str, staging: &Path) -> Result<Self, CommandError> {
        activity("pluginFolderCheck", &[tree], |env, activity, values| {
            env.call_method(
                activity,
                "pluginFolderCheck",
                "(Ljava/lang/String;)V",
                values,
            )?
            .v()
        })?;
        Ok(Self {
            tree: tree.to_owned(),
            staging: staging.to_owned(),
        })
    }
}

impl FolderFiles for Tree {
    fn entries(&self, relative: &str) -> Result<(Vec<Entry>, usize), CommandError> {
        let listing = activity(
            "pluginFolderEntries",
            &[&self.tree, relative],
            |env, activity, values| {
                let value = env
                    .call_method(
                        activity,
                        "pluginFolderEntries",
                        "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                        values,
                    )?
                    .l()?;
                text(env, value)
            },
        )?
        .ok_or_else(|| CommandError::internal("the folder listing is empty"))?;
        let listing: Listing = serde_json::from_str(&listing)?;
        if listing.over {
            return Err(over_scan_budget());
        }
        let found = listing.entries.len();
        let entries: Vec<_> = listing
            .entries
            .into_iter()
            .filter(|entry| entry.name.len() <= 256 && folder_path(&entry.name, false).is_ok())
            .map(|entry| Entry {
                relative_path: child_path(relative, &entry.name),
                name: entry.name,
                kind: if entry.directory { "directory" } else { "file" },
                size: entry.size,
                modified_at: entry.modified_at,
            })
            .collect();
        let left_out = found - entries.len();
        Ok((entries, left_out))
    }

    fn open(&self, relative: &str) -> Result<Option<File>, CommandError> {
        activity(
            "pluginFolderOpen",
            &[&self.tree, relative],
            |env, activity, values| {
                env.call_method(
                    activity,
                    "pluginFolderOpen",
                    "(Ljava/lang/String;Ljava/lang/String;)I",
                    values,
                )?
                .i()
            },
        )
        .map(opened)
    }

    fn write(
        &self,
        relative: &str,
        source: &mut dyn Read,
        replaces: bool,
    ) -> Result<(), CommandError> {
        std::fs::create_dir_all(&self.staging)?;
        let mut ready = tempfile::tempfile_in(&self.staging)?;
        std::io::copy(source, &mut ready)?;
        ready.seek(SeekFrom::Start(0))?;
        let descriptor = if replaces {
            activity(
                "pluginFolderOverwrite",
                &[&self.tree, relative],
                |env, activity, values| {
                    env.call_method(
                        activity,
                        "pluginFolderOverwrite",
                        "(Ljava/lang/String;Ljava/lang/String;)I",
                        values,
                    )?
                    .i()
                },
            )
        } else {
            activity(
                "pluginFolderCreate",
                &[&self.tree, relative],
                |env, activity, values| {
                    env.call_method(
                        activity,
                        "pluginFolderCreate",
                        "(Ljava/lang/String;Ljava/lang/String;)I",
                        values,
                    )?
                    .i()
                },
            )
        }?;
        let mut file = opened(descriptor)
            .ok_or_else(|| CommandError::internal("the document did not open"))?;
        let written = std::io::copy(&mut ready, &mut file).and_then(|_| file.flush());
        drop(file);
        if let Err(error) = written {
            // A new file cut short is no file; an old one has lost its text
            // already, and the plugin sees it as changed.
            if !replaces {
                if let Err(left) = self.remove(relative) {
                    log::warn!(
                        "an unfinished file stayed in a plugin's folder: {}",
                        left.code
                    );
                }
            }
            return Err(error.into());
        }
        Ok(())
    }

    fn remove(&self, relative: &str) -> Result<(), CommandError> {
        activity(
            "pluginFolderRemove",
            &[&self.tree, relative],
            |env, activity, values| {
                env.call_method(
                    activity,
                    "pluginFolderRemove",
                    "(Ljava/lang/String;Ljava/lang/String;)V",
                    values,
                )?
                .v()
            },
        )
    }

    /// Providers move documents or do not, and rename within one folder only:
    /// a copy that is there before the original goes works with all of them.
    fn rename(&self, from: &str, to: &str) -> Result<(), CommandError> {
        let mut source = FolderFiles::open(self, from)?.ok_or_else(|| changed(from))?;
        self.write(to, &mut source, false)?;
        self.remove(from)
    }
}

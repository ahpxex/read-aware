//! A Windows PATH value as text: entries between semicolons, compared as
//! Windows does. Everything that is not our entry stays as it was written.

fn is(entry: &str, directory: &str) -> bool {
    let plain = |text: &str| {
        text.trim()
            .trim_matches('"')
            .trim_end_matches(['\\', '/'])
            .to_lowercase()
    };
    plain(entry) == plain(directory)
}

pub(super) fn lists(path: &str, directory: &str) -> bool {
    path.split(';').any(|entry| is(entry, directory))
}

pub(super) fn with(path: &str, directory: &str) -> String {
    if lists(path, directory) {
        return path.to_owned();
    }
    let separator = if path.is_empty() || path.ends_with(';') {
        ""
    } else {
        ";"
    };
    format!("{path}{separator}{directory}")
}

pub(super) fn without(path: &str, directory: &str) -> String {
    let kept: Vec<&str> = path
        .split(';')
        .filter(|entry| !is(entry, directory))
        .collect();
    kept.join(";")
}

#[cfg(test)]
mod tests {
    use super::*;

    const OURS: &str = r"C:\Users\Ada\AppData\Local\ReadAware\cli";

    #[test]
    fn our_directory_joins_the_path_once_and_leaves_the_rest_as_written() {
        for before in [
            "",
            r"%USERPROFILE%\bin",
            r"%USERPROFILE%\bin;C:\Tools\",
            r"C:\a;;C:\b;",
        ] {
            let after = with(before, OURS);
            assert!(lists(&after, OURS));
            assert_eq!(with(&after, OURS), after);
            assert!(after.starts_with(before));
            assert_eq!(
                without(&after, OURS).trim_end_matches(';'),
                before.trim_end_matches(';')
            );
        }
    }

    #[test]
    fn an_entry_is_the_same_directory_however_it_is_written() {
        for entry in [
            OURS.to_uppercase(),
            format!("{OURS}\\"),
            format!("\"{OURS}\""),
        ] {
            assert!(lists(&format!(r"C:\a;{entry}"), OURS), "{entry}");
            assert_eq!(without(&format!(r"C:\a;{entry}"), OURS), r"C:\a");
        }
        assert!(!lists(&format!(r"{OURS}2;C:\cli"), OURS));
    }
}

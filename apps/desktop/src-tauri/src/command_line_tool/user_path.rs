//! The user's own PATH, in the registry; the machine's is not ours to change.
use super::search_path;
use crate::error::CommandError;
use std::io;
use winreg::{
    enums::{RegType, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_EXPAND_SZ, REG_SZ},
    types::{FromRegValue, ToRegValue},
    RegKey,
};

const VALUE: &str = "Path";

pub(super) struct UserPath {
    key: String,
}

fn failed(doing: &str, error: io::Error) -> CommandError {
    CommandError::new(
        "settings/unavailable",
        format!("{doing} the user's PATH: {error}"),
    )
}

impl UserPath {
    pub fn of_the_user() -> Self {
        Self {
            key: "Environment".into(),
        }
    }

    /// A PATH no terminal reads, for an isolated instance.
    pub fn isolated(identifier: &str) -> Self {
        Self {
            key: format!("Software\\{identifier}\\Environment"),
        }
    }

    /// The value and its type: `%USERPROFILE%` in it must stay expandable.
    fn read(&self) -> Result<(String, RegType), CommandError> {
        let value = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(&self.key, KEY_READ)
            .and_then(|key| key.get_raw_value(VALUE));
        match value {
            Ok(value) if value.vtype == REG_SZ || value.vtype == REG_EXPAND_SZ => {
                let text = String::from_reg_value(&value).map_err(|e| failed("Reading", e))?;
                Ok((text, value.vtype))
            }
            Ok(_) => Err(CommandError::new(
                "settings/unavailable",
                "The user's PATH has an unexpected registry type",
            )),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Ok((String::new(), REG_EXPAND_SZ))
            }
            Err(error) => Err(failed("Reading", error)),
        }
    }

    pub fn lists(&self, directory: &str) -> Result<bool, CommandError> {
        Ok(search_path::lists(&self.read()?.0, directory))
    }

    pub fn add(&self, directory: &str) -> Result<(), CommandError> {
        self.edit(|path| search_path::with(path, directory))
    }

    pub fn remove(&self, directory: &str) -> Result<(), CommandError> {
        self.edit(|path| search_path::without(path, directory))
    }

    fn edit(&self, change: impl FnOnce(&str) -> String) -> Result<(), CommandError> {
        let (before, kind) = self.read()?;
        let after = change(&before);
        if after == before {
            return Ok(());
        }
        let mut value = after.to_reg_value();
        value.vtype = kind;
        RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey_with_flags(&self.key, KEY_WRITE)
            .and_then(|(key, _)| key.set_raw_value(VALUE, &value))
            .map_err(|error| failed("Writing", error))?;
        announce();
        Ok(())
    }
}

/// Tells Explorer, so that the next terminal it opens has the new PATH.
fn announce() {
    use windows::{
        core::w,
        Win32::{
            Foundation::{LPARAM, WPARAM},
            UI::WindowsAndMessaging::{
                SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
            },
        },
    };
    let changed = w!("Environment");
    // SAFETY: the string is static, and the call outlives no borrowed data. A
    // window that does not answer only learns of the change at the next login.
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(changed.as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            1000,
            None,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_keeps_its_type_and_its_other_entries() {
        let test = UserPath::isolated(&format!("com.readaware.test-{}", uuid::Uuid::new_v4()));
        let user = RegKey::predef(HKEY_CURRENT_USER);
        test.add(r"C:\Readaware\cli").unwrap();
        assert_eq!(
            test.read().unwrap(),
            (r"C:\Readaware\cli".into(), REG_EXPAND_SZ)
        );
        let (key, _) = user.create_subkey(&test.key).unwrap();
        key.set_value(VALUE, &r"C:\Tools").unwrap();
        test.add(r"C:\Readaware\cli").unwrap();
        assert!(test.lists(r"c:\readaware\CLI\").unwrap());
        assert_eq!(
            test.read().unwrap(),
            (r"C:\Tools;C:\Readaware\cli".into(), REG_SZ)
        );
        test.remove(r"C:\Readaware\cli").unwrap();
        assert_eq!(test.read().unwrap(), (r"C:\Tools".into(), REG_SZ));
        user.delete_subkey_all(test.key.trim_end_matches("\\Environment"))
            .unwrap();
    }
}

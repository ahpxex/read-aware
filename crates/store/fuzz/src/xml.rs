//! Fuzzed XML text: values escaped as a writer escapes them, raw (so markup
//! and entities reach the parser), or long runs of one character.
use arbitrary::Arbitrary;

#[derive(Arbitrary, Debug, Clone)]
pub enum Text {
    Plain(String),
    Raw(String),
    /// `count` copies of `ch`: the value too long for any field.
    Long {
        ch: char,
        count: u16,
    },
    /// A word list of `count` copies: many short values in one.
    Repeated {
        word: String,
        separator: char,
        count: u16,
    },
}

pub fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c => out.push(c),
        }
    }
    out
}

impl Text {
    pub fn render(&self) -> String {
        match self {
            Text::Plain(value) => escape(value),
            Text::Raw(value) => value.clone(),
            Text::Long { ch, count } => escape(&ch.to_string()).repeat(usize::from(*count) * 4),
            Text::Repeated {
                word,
                separator,
                count,
            } => {
                let word = escape(&word.chars().take(64).collect::<String>());
                let separator = escape(&separator.to_string());
                vec![word; usize::from(*count) % 4096].join(&separator)
            }
        }
    }
}

/// An attribute value: quoted, its content escaped (or not).
pub fn attribute(name: &str, value: &Text) -> String {
    format!(" {name}=\"{}\"", value.render().replace('"', "&quot;"))
}

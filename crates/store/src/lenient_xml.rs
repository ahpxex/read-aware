//! XML as books have it, read for what it says: the mistakes the engine mends
//! (`xml-document.ts` in foliate-js) do not hide a book's title or its cover.

use quick_xml::{
    escape::resolve_html5_entity,
    events::{attributes::Attribute, BytesRef},
    reader::Config,
    Reader,
};

/// A document's text without the characters XML has no room for.
pub(crate) fn without_control_characters(mut text: String) -> String {
    let forbidden = |character: char| matches!(character, '\0'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}');
    if text.contains(forbidden) {
        text.retain(|character| !forbidden(character));
    }
    text
}

/// An attribute with its references resolved, or as it stands when they are
/// none (`href="a&b.jpg"`).
pub(crate) fn attribute_value(
    attribute: &Attribute<'_>,
    reader: &Reader<&[u8]>,
) -> Result<String, String> {
    if let Ok(value) =
        attribute.decode_and_unescape_value_with(reader.decoder(), resolve_html5_entity)
    {
        return Ok(value.into_owned());
    }
    reader
        .decoder()
        .decode(&attribute.value)
        .map(|value| value.into_owned())
        .map_err(|error| error.to_string())
}

/// What `&name;` stands for: XML's entities, HTML's, a character by its
/// number, or itself when it is none of them.
pub(crate) fn reference_text(reference: &BytesRef<'_>) -> Result<String, String> {
    if let Ok(Some(character)) = reference.resolve_char_ref() {
        return Ok(character.to_string());
    }
    let name = reference.decode().map_err(|error| error.to_string())?;
    Ok(resolve_html5_entity(&name).map_or_else(|| format!("&{name};"), str::to_owned))
}

/// A reader of documents that are seldom as strict as XML.
pub(crate) fn lenient_reader(xml: &str) -> Reader<&[u8]> {
    let mut reader = Reader::from_str(xml);
    be_lenient(reader.config_mut());
    reader
}

pub(crate) fn be_lenient(config: &mut Config) {
    config.allow_dangling_amp = true;
    config.allow_unmatched_ends = true;
    config.check_end_names = false;
}

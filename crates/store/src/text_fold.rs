//! Letters without their case, the native twin of
//! `packages/core/src/search-fold.ts`: what a search compares.

/// Letters as `foldCase` has them: the Turkish i's are one letter, and case
/// makes no difference.
pub fn fold_case(text: &str) -> String {
    text.replace(['I', 'İ', 'ı'], "i").to_lowercase()
}

/// The quotation marks and apostrophes print curves, as they are typed
/// (`straightenQuotes`).
pub fn straighten(c: char) -> char {
    match c {
        '‘' | '’' => '\'',
        '“' | '”' => '"',
        _ => c,
    }
}

/// One character as `foldPrinted` has it: `foldCase`, with quotation marks
/// and apostrophes straight, and the sigma that ends a Greek word as any
/// other. Always one character, of as many UTF-16 units.
pub fn fold_printed(c: char) -> char {
    match c {
        _ if c.is_ascii() => match c {
            'A'..='Z' => c.to_ascii_lowercase(),
            _ => c,
        },
        // Han, kana and Hangul have no case: most of a book in them skips the table.
        '\u{2e80}'..='\u{a63f}' | '\u{ac00}'..='\u{d7ff}' => c,
        'İ' | 'ı' => 'i',
        'ς' => 'σ',
        '‘' | '’' | '“' | '”' => straighten(c),
        _ => {
            let mut lower = c.to_lowercase();
            match (lower.next(), lower.next()) {
                (Some(one), None) => one,
                _ => c,
            }
        }
    }
}

/// A text folded by `fold_printed`, with the way back from its byte offsets:
/// some letters take more bytes in one case than in the other.
pub struct Folded {
    pub text: String,
    /// Where the two drift apart: from this folded byte on, the original is
    /// at this byte and runs along with it until the next entry.
    drifts: Vec<(usize, usize)>,
}

impl Folded {
    pub fn new(original: &str) -> Self {
        let mut text = String::with_capacity(original.len());
        let mut drifts = vec![(0, 0)];
        for (at, c) in original.char_indices() {
            let folded = fold_printed(c);
            text.push(folded);
            if folded.len_utf8() != c.len_utf8() {
                drifts.push((text.len(), at + c.len_utf8()));
            }
        }
        Self { text, drifts }
    }

    /// The original's byte offset at a folded one (a character boundary).
    pub fn original(&self, folded: usize) -> usize {
        let drift = self.drifts.partition_point(|(from, _)| *from <= folded) - 1;
        let (from, original) = self.drifts[drift];
        original + (folded - from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_character_folds_to_one_of_its_own_length() {
        for c in '\0'..=char::MAX {
            let folded = fold_printed(c);
            assert_eq!(folded.len_utf16(), c.len_utf16(), "{c:?}");
            assert_eq!(fold_printed(folded), folded, "{c:?}");
            let lower: String = match c {
                'I' | 'İ' | 'ı' => "i".into(),
                'ς' => "σ".into(),
                _ => straighten(c).to_lowercase().collect(),
            };
            assert_eq!(folded.to_string(), lower, "{c:?}");
        }
    }

    #[test]
    fn every_place_in_a_folded_text_is_found_in_the_original() {
        let original = "“İıK’ Ⱥẞ 汉字 😀𐐀” ΟΔΟΣ’s END";
        let folded = Folded::new(original);
        assert_eq!(folded.text, "\"iik' ⱥß 汉字 😀𐐨\" οδοσ's end");
        let places = |text: &str| -> Vec<usize> {
            text.char_indices()
                .map(|(at, _)| at)
                .chain([text.len()])
                .collect()
        };
        assert_eq!(
            places(&folded.text)
                .into_iter()
                .map(|at| folded.original(at))
                .collect::<Vec<_>>(),
            places(original)
        );
    }
}

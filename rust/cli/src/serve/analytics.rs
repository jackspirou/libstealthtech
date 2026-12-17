//! Analytics of the page that the local server gives.
//!
//! The page sends its usage events to Google Analytics with the label
//! `local`, unless the user turns analytics off. The exported site has its
//! own analytics, and this setting does not change it.

use std::borrow::Cow;

/// Whether the page of the local server sends analytics.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Analytics {
    On,
    Off,
}

/// The start tag of the `<html>` element of the embedded page.
const HTML_TAG: &str = r#"<html lang="en">"#;

/// The start tag with the mark that starts analytics in the page script.
const MARKED_HTML_TAG: &str = r#"<html lang="en" data-analytics="local">"#;

impl Analytics {
    /// The setting of this process: off with `--no-analytics`, and off with
    /// `DO_NOT_TRACK` in the environment.
    pub fn of_process(no_analytics: bool) -> Self {
        let do_not_track = std::env::var_os("DO_NOT_TRACK");
        let do_not_track = do_not_track.as_deref().map(|value| value.to_string_lossy());
        Self::new(no_analytics, do_not_track.as_deref())
    }

    /// The setting for the `--no-analytics` flag and the value of
    /// `DO_NOT_TRACK`. Each value of the variable turns analytics off, but
    /// not an empty value, `0`, or `false`.
    fn new(no_analytics: bool, do_not_track: Option<&str>) -> Self {
        let do_not_track = do_not_track.map(str::trim).is_some_and(|value| {
            !value.is_empty() && value != "0" && !value.eq_ignore_ascii_case("false")
        });
        if no_analytics || do_not_track {
            Self::Off
        } else {
            Self::On
        }
    }

    /// The page of the local server, from the embedded page.
    ///
    /// With analytics on, the `<html>` element gets the mark. With no mark,
    /// the page script defines no `gtag` and makes no request to Google.
    pub fn page(self, embedded: Cow<'static, [u8]>) -> Cow<'static, [u8]> {
        match self {
            Self::Off => embedded,
            Self::On => {
                let page = String::from_utf8_lossy(&embedded);
                Cow::Owned(page.replacen(HTML_TAG, MARKED_HTML_TAG, 1).into_bytes())
            }
        }
    }

    /// The line that the server prints at its start.
    pub fn notice(self) -> &'static str {
        match self {
            Self::On => {
                "Analytics: on. The page sends usage events to Google Analytics with the \
                 label \"local\". To turn it off, use --no-analytics or DO_NOT_TRACK=1."
            }
            Self::Off => "Analytics: off. The page makes no request to Google.",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_flag_or_the_do_not_track_variable_turns_analytics_off() {
        let cases = [
            (false, None, Analytics::On),
            (true, None, Analytics::Off),
            (false, Some("1"), Analytics::Off),
            (false, Some("true"), Analytics::Off),
            (true, Some("0"), Analytics::Off),
            // The variable asks for nothing with these values
            (false, Some("0"), Analytics::On),
            (false, Some("false"), Analytics::On),
            (false, Some(""), Analytics::On),
        ];

        for (no_analytics, do_not_track, expected) in cases {
            assert_eq!(
                Analytics::new(no_analytics, do_not_track),
                expected,
                "--no-analytics: {no_analytics}, DO_NOT_TRACK: {do_not_track:?}"
            );
        }
    }
}

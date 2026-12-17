//! RustEmbed static file serving for the web UI.

use std::borrow::Cow;

use axum::body::Bytes;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use rust_embed::{Embed, EmbeddedFile};
use sha2::{Digest, Sha256};

use super::analytics::Analytics;

/// Embedded static files from `src/serve/static/`.
///
/// The `debug-embed` feature is enabled, so files are compiled into the
/// binary in both debug and release builds. Recompile after changing static
/// files (including after `make wasm-embed`).
#[derive(Embed)]
#[folder = "src/serve/static/"]
pub struct StaticFiles;

/// The app page of the local server.
///
/// The page is the embedded `index.html` with the analytics setting of the
/// server. Its `ETag` is the hash of the bytes that the server sends. Thus a
/// client that has the page of one setting gets the page of the other
/// setting after a change.
#[derive(Clone)]
pub struct Page {
    data: Bytes,
    etag: String,
}

impl Page {
    pub fn new(analytics: Analytics) -> anyhow::Result<Self> {
        let embedded = StaticFiles::get("index.html")
            .ok_or_else(|| anyhow::anyhow!("index.html not found in embedded files"))?;
        let data = match analytics.page(embedded.data) {
            Cow::Borrowed(data) => Bytes::from_static(data),
            Cow::Owned(data) => Bytes::from(data),
        };
        let etag = format!("\"{}\"", hex::encode(Sha256::digest(&data)));
        Ok(Self { data, etag })
    }

    fn response(&self, headers: &HeaderMap) -> Response {
        cached_response(headers, "text/html", self.etag.clone(), self.data.clone())
    }
}

/// Serve embedded static files, with SPA fallback to the app page.
///
/// - `.wasm` files are served with `application/wasm` MIME type
/// - Each file has an `ETag`. A client that has the file gets `304 Not
///   Modified` with no body.
pub async fn static_handler(
    page: &Page,
    uri: axum::http::Uri,
    headers: HeaderMap,
) -> impl IntoResponse {
    let raw = uri.path().trim_start_matches('/');

    // Map directory-style URLs to their index.html
    let owned;
    let path = if raw.is_empty() {
        "index.html"
    } else if raw.ends_with('/') {
        owned = format!("{raw}index.html");
        &owned
    } else {
        raw
    };

    // The app page is not the embedded file: it has the analytics setting
    if path == "index.html" {
        return page.response(&headers);
    }

    match StaticFiles::get(path) {
        Some(content) => {
            // Use explicit MIME for .wasm files; mime_guess may not know it
            let mime = if path.ends_with(".wasm") {
                "application/wasm".to_string()
            } else {
                mime_guess::from_path(path)
                    .first_or_octet_stream()
                    .to_string()
            };
            file_response(&headers, &mime, content)
        }
        None => {
            // Don't SPA-fallback for asset requests — return 404 so the
            // browser gets a clear error instead of HTML with wrong MIME type.
            if path.contains('.') {
                return StatusCode::NOT_FOUND.into_response();
            }

            // SPA fallback to the app page (unified single-page UI)
            page.response(&headers)
        }
    }
}

/// The response for one embedded file.
///
/// The `ETag` is the hash of the content, so it changes only when the file
/// changes. `no-cache` makes the client ask each time, and the answer for a
/// file that the client has is `304 Not Modified` with no body. The body of
/// a full response is the embedded data, with no copy.
fn file_response(headers: &HeaderMap, content_type: &str, file: EmbeddedFile) -> Response {
    let etag = format!("\"{}\"", hex::encode(file.metadata.sha256_hash()));
    cached_response(headers, content_type, etag, file.data)
}

/// The response for a body with the `ETag` `etag`: the body, or `304 Not
/// Modified` with no body for a client that has it.
fn cached_response(
    headers: &HeaderMap,
    content_type: &str,
    etag: String,
    body: impl IntoResponse,
) -> Response {
    let client_has_the_body = headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .any(|value| names_etag(value, &etag));
    let cache_headers = [(ETAG, etag), (CACHE_CONTROL, "no-cache".to_string())];

    if client_has_the_body {
        return (StatusCode::NOT_MODIFIED, cache_headers).into_response();
    }
    (
        cache_headers,
        [(CONTENT_TYPE, content_type.to_string())],
        body,
    )
        .into_response()
}

/// Whether an `If-None-Match` value names `etag`.
///
/// This is the weak comparison of RFC 9110: a `W/` prefix is ignored, and
/// `*` names each file.
fn names_etag(if_none_match: &HeaderValue, etag: &str) -> bool {
    if_none_match.to_str().is_ok_and(|list| {
        list.split(',')
            .map(str::trim)
            .any(|tag| tag == "*" || tag.strip_prefix("W/").unwrap_or(tag) == etag)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    /// A request to the server with analytics off.
    async fn get(path: &str, if_none_match: Option<&str>) -> Response {
        get_with(Analytics::Off, path, if_none_match).await
    }

    async fn get_with(analytics: Analytics, path: &str, if_none_match: Option<&str>) -> Response {
        let page = Page::new(analytics).unwrap();
        let mut headers = HeaderMap::new();
        if let Some(value) = if_none_match {
            headers.insert(IF_NONE_MATCH, value.parse().unwrap());
        }
        static_handler(&page, path.parse().unwrap(), headers)
            .await
            .into_response()
    }

    fn etag(response: &Response) -> String {
        let etag = response
            .headers()
            .get(ETAG)
            .expect("the response has an ETag");
        etag.to_str().unwrap().to_string()
    }

    /// The start tag of the `<html>` element of a page.
    fn html_tag(page: &[u8]) -> String {
        let page = String::from_utf8_lossy(page);
        let start = page.find("<html").expect("the page has an <html> element");
        let end = start + page[start..].find('>').unwrap();
        page[start..=end].to_string()
    }

    #[tokio::test]
    async fn the_page_has_the_local_analytics_mark_only_with_analytics_on() {
        let embedded = StaticFiles::get("index.html").unwrap();
        let on = get_with(Analytics::On, "/", None).await;
        let off = get_with(Analytics::Off, "/", None).await;
        let (etag_on, etag_off) = (etag(&on), etag(&off));

        // The page script starts analytics only for this mark. The mark of
        // the exported site would change the mode of the page.
        assert_eq!(
            html_tag(&body(on).await),
            r#"<html lang="en" data-analytics="local">"#
        );
        assert_eq!(body(off).await, embedded.data.as_ref());
        assert_eq!(html_tag(&embedded.data), r#"<html lang="en">"#);

        // Each path of the page gives the page of the setting
        for path in ["/index.html", "/remote"] {
            let page = get_with(Analytics::On, path, None).await;
            assert_eq!(etag(&page), etag_on, "{path}");
            assert_eq!(page.headers()[CONTENT_TYPE], "text/html", "{path}");
            assert_eq!(
                html_tag(&body(page).await),
                r#"<html lang="en" data-analytics="local">"#,
                "{path}"
            );
            assert_eq!(
                etag(&get_with(Analytics::Off, path, None).await),
                etag_off,
                "{path}"
            );
        }

        // A client with the page of one setting gets the page of the other
        // setting, so the opt-out needs no reload without the cache.
        let same_setting = get_with(Analytics::On, "/", Some(&etag_on)).await;
        assert_eq!(same_setting.status(), StatusCode::NOT_MODIFIED);
        let turned_off = get_with(Analytics::Off, "/", Some(&etag_on)).await;
        assert_eq!(turned_off.status(), StatusCode::OK);
        assert_eq!(body(turned_off).await, embedded.data.as_ref());
    }

    async fn body(response: Response) -> Vec<u8> {
        to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec()
    }

    #[tokio::test]
    async fn a_client_that_has_a_file_gets_no_second_copy_of_it() {
        let file = StaticFiles::get("style.css").unwrap();

        let first = get("/style.css", None).await;
        assert_eq!(first.status(), StatusCode::OK);
        assert_eq!(first.headers()[CONTENT_TYPE], "text/css");
        let etag = first
            .headers()
            .get(ETAG)
            .expect("the first response has an ETag")
            .to_str()
            .unwrap()
            .to_string();
        // The client must ask each time, so that it sees a new build at once.
        assert_eq!(first.headers()[CACHE_CONTROL], "no-cache");
        assert_eq!(body(first).await, file.data.as_ref());

        let has_the_file = [
            etag.clone(),
            format!("W/{etag}"),
            format!("\"an-older-file\", {etag}"),
            "*".to_string(),
        ];
        for if_none_match in has_the_file {
            let again = get("/style.css", Some(&if_none_match)).await;
            assert_eq!(again.status(), StatusCode::NOT_MODIFIED, "{if_none_match}");
            assert_eq!(again.headers()[ETAG], etag.as_str(), "{if_none_match}");
            assert!(body(again).await.is_empty(), "{if_none_match}");
        }

        let has_an_older_file = get("/style.css", Some("\"an-older-file\"")).await;
        assert_eq!(has_an_older_file.status(), StatusCode::OK);
        assert_eq!(has_an_older_file.headers()[ETAG], etag.as_str());
        assert_eq!(body(has_an_older_file).await, file.data.as_ref());
    }

    #[tokio::test]
    async fn a_page_route_is_confirmed_by_the_etag_of_the_page() {
        let page = get("/", None).await;
        let etag = page
            .headers()
            .get(ETAG)
            .expect("the page response has an ETag")
            .clone();

        let route = get("/remote", Some(etag.to_str().unwrap())).await;
        assert_eq!(route.status(), StatusCode::NOT_MODIFIED);
        assert!(body(route).await.is_empty());
    }
}

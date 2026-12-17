//! RustEmbed static file serving for the web UI.

use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use rust_embed::{Embed, EmbeddedFile};

/// Embedded static files from `src/serve/static/`.
///
/// The `debug-embed` feature is enabled, so files are compiled into the
/// binary in both debug and release builds. Recompile after changing static
/// files (including after `make wasm-embed`).
#[derive(Embed)]
#[folder = "src/serve/static/"]
pub struct StaticFiles;

/// Serve embedded static files, with SPA fallback to `index.html`.
///
/// - `.wasm` files are served with `application/wasm` MIME type
/// - Each file has an `ETag`. A client that has the file gets `304 Not
///   Modified` with no body.
pub async fn static_handler(uri: axum::http::Uri, headers: HeaderMap) -> impl IntoResponse {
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
            file_response(&headers, mime, content)
        }
        None => {
            // Don't SPA-fallback for asset requests — return 404 so the
            // browser gets a clear error instead of HTML with wrong MIME type.
            if path.contains('.') {
                return StatusCode::NOT_FOUND.into_response();
            }

            // SPA fallback to index.html (unified single-page UI)
            match StaticFiles::get("index.html") {
                Some(content) => file_response(&headers, "text/html".to_string(), content),
                None => StatusCode::NOT_FOUND.into_response(),
            }
        }
    }
}

/// The response for one embedded file.
///
/// The `ETag` is the hash of the content, so it changes only when the file
/// changes. `no-cache` makes the client ask each time, and the answer for a
/// file that the client has is `304 Not Modified` with no body. The body of
/// a full response is the embedded data, with no copy.
fn file_response(headers: &HeaderMap, content_type: String, file: EmbeddedFile) -> Response {
    let etag = format!("\"{}\"", hex::encode(file.metadata.sha256_hash()));
    let client_has_the_file = headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .any(|value| names_etag(value, &etag));
    let cache_headers = [(ETAG, etag), (CACHE_CONTROL, "no-cache".to_string())];

    if client_has_the_file {
        return (StatusCode::NOT_MODIFIED, cache_headers).into_response();
    }
    (cache_headers, [(CONTENT_TYPE, content_type)], file.data).into_response()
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

    async fn get(path: &str, if_none_match: Option<&str>) -> Response {
        let mut headers = HeaderMap::new();
        if let Some(value) = if_none_match {
            headers.insert(IF_NONE_MATCH, value.parse().unwrap());
        }
        static_handler(path.parse().unwrap(), headers)
            .await
            .into_response()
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

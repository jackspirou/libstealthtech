//! Web server for browser-based StealthTech remote control.
//!
//! Provides a REST API for device control, a WebSocket endpoint for
//! real-time BLE notification streaming, and an embedded SPA web UI.

mod analytics;
mod api;
mod docs;
mod embed;
mod state;
mod ws;

use std::borrow::Cow;
use std::path::Path;

use axum::Router;
use axum::http::{HeaderMap, Uri};
use axum::response::{IntoResponse, Response};
use sha2::{Digest, Sha256};

pub use analytics::Analytics;

/// Start the web server on the given port.
///
/// This is the entry point for the `stealthtech serve` subcommand.
pub async fn run(port: u16, analytics: Analytics) -> anyhow::Result<()> {
    let state = state::AppState::new().await?;
    tokio::spawn(api::watch_link(state.clone()));

    let page = embed::Page::new(analytics)?;
    let app = Router::new()
        .nest("/api", api::routes())
        .route("/ws", axum::routing::get(ws::handler))
        .fallback(move |uri: Uri, headers: HeaderMap| site_handler(page, uri, headers))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{}", port)).await?;
    println!("StealthTech web UI: http://localhost:{}", port);
    println!("{}", analytics.notice());
    axum::serve(listener, app).await?;
    Ok(())
}

/// Each path that is not a path of the API: a documentation page, the app
/// page, or an embedded file of the web UI.
async fn site_handler(page: embed::Page, uri: Uri, headers: HeaderMap) -> Response {
    match docs::response(uri.path()) {
        Some(response) => response,
        None => embed::static_handler(&page, uri, headers)
            .await
            .into_response(),
    }
}

/// One file of the exported site.
struct SiteFile {
    /// The path in the site, with `/` between its parts.
    path: String,
    data: Cow<'static, [u8]>,
    /// Whether the app page loads the file. The service worker of the site
    /// keeps these files, so that the next load of the page needs no network.
    app: bool,
}

impl SiteFile {
    fn new(path: &str, data: impl Into<Cow<'static, [u8]>>, app: bool) -> Self {
        Self {
            path: path.to_string(),
            data: data.into(),
            app,
        }
    }
}

/// Export static Web Bluetooth files to a directory.
///
/// Writes the embedded UI files needed for standalone Web Bluetooth operation
/// (no server required), the documentation pages, and a service worker. The
/// output can be hosted on any static file server.
///
/// A build that does not have one of the UI files gives an error, and the
/// export then writes no file.
pub fn export(output: &Path) -> anyhow::Result<()> {
    export_files(output, embedded)
}

/// A file of the web UI from the files that the build embeds.
fn embedded(file: &str) -> Option<Cow<'static, [u8]>> {
    embed::StaticFiles::get(file).map(|content| content.data)
}

/// Export the site with the files of the web UI that `ui_file` gives.
fn export_files(
    output: &Path,
    ui_file: impl Fn(&str) -> Option<Cow<'static, [u8]>>,
) -> anyhow::Result<()> {
    let mut site = site_files(ui_file)?;
    let worker = service_worker(&site);
    site.push(SiteFile::new("sw.js", worker.into_bytes(), false));

    for file in &site {
        let target = output.join(&file.path);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(target, &file.data)?;
        println!("  {}", file.path);
    }

    println!("\nExported to: {}", output.display());
    println!("Serve this directory and open it in Chrome to use Web Bluetooth mode.");
    Ok(())
}

/// The files of the exported site, but not its service worker.
fn site_files(
    ui_file: impl Fn(&str) -> Option<Cow<'static, [u8]>>,
) -> anyhow::Result<Vec<SiteFile>> {
    // The embedded files that the app page loads in standalone Web Bluetooth mode
    const APP_FILES: [&str; 10] = [
        "style.css",
        "shared.js",
        "profiles.js",
        "layout.js",
        "settings.js",
        "bluetooth.js",
        "favicon.svg",
        "manifest.json",
        "pkg/libstealthtech_wasm.js",
        "pkg/libstealthtech_wasm_bg.wasm",
    ];
    // The embedded files that only a crawler reads
    const OTHER_FILES: [&str; 1] = ["robots.txt"];

    let mut site = Vec::new();

    // index.html, without the server-only app.js script tag
    let index_raw = ui_file("index.html")
        .ok_or_else(|| anyhow::anyhow!("index.html not found in embedded files"))?;
    let index_html = String::from_utf8_lossy(index_raw.as_ref())
        .lines()
        .filter(|line| !line.contains("<!-- server-only -->"))
        .collect::<Vec<_>>()
        .join("\n");
    let index_html = index_html.replace("<html lang=\"en\">", "<html lang=\"en\" data-export>");
    site.push(SiteFile::new("index.html", index_html.into_bytes(), true));

    let mut absent = Vec::new();
    for (files, app) in [(&APP_FILES[..], true), (&OTHER_FILES[..], false)] {
        for file in files {
            match ui_file(file) {
                Some(data) => site.push(SiteFile::new(file, data, app)),
                None => absent.push(*file),
            }
        }
    }
    // A site with a file absent does not operate, so it is not a result
    if !absent.is_empty() {
        anyhow::bail!(
            "{} not found in embedded files. Run `make wasm-embed`, then build again.",
            absent.join(", ")
        );
    }

    // Documentation pages from embedded Markdown
    for (filename, content) in docs::render_all() {
        let path = format!("docs/{filename}");
        site.push(SiteFile::new(&path, content.into_bytes(), false));
    }
    let index = docs::render_index();
    site.push(SiteFile::new("docs/index.html", index.into_bytes(), false));
    let stylesheet = format!("docs/{}", docs::STYLESHEET_FILE);
    site.push(SiteFile::new(
        &stylesheet,
        docs::STYLESHEET.as_bytes(),
        false,
    ));

    // The sitemap with the doc pages, in place of the embedded sitemap
    let sitemap = docs::generate_sitemap();
    site.push(SiteFile::new("sitemap.xml", sitemap.into_bytes(), false));

    Ok(site)
}

/// The service worker of the exported site.
///
/// It starts with the list of the files of the app page and with a build
/// hash of their paths and contents. The hash names the cache of the worker.
/// Thus a new build replaces the cache, and an equal build keeps it.
fn service_worker(site: &[SiteFile]) -> String {
    let mut hash = Sha256::new();
    let mut app_files = Vec::new();
    for file in site.iter().filter(|file| file.app) {
        hash.update(file.path.as_bytes());
        hash.update([0]);
        hash.update((file.data.len() as u64).to_le_bytes());
        hash.update(&file.data);
        app_files.push(file.path.as_str());
    }
    let build = hex::encode(&hash.finalize()[..8]);
    let app_files = serde_json::to_string(&app_files).expect("a list of strings is JSON");

    format!(
        "const BUILD = \"{build}\";\nconst APP_FILES = {app_files};\n\n{}",
        include_str!("sw-export.js")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use axum::http::header::{CONTENT_TYPE, LOCATION};
    use std::path::PathBuf;

    /// The exported site, in a directory that exists only during one test.
    struct Site(PathBuf);

    impl Site {
        /// The place for the site of one test, with no file in it.
        fn place(test: &str) -> Self {
            let name = format!("stealthtech-export-{}-{test}", std::process::id());
            let directory = std::env::temp_dir().join(name);
            let _ = std::fs::remove_dir_all(&directory);
            Self(directory)
        }

        fn export(test: &str) -> Self {
            let site = Self::place(test);
            export_files(&site.0, ui_file).unwrap();
            site
        }

        fn text(&self, file: &str) -> String {
            std::fs::read_to_string(self.0.join(file))
                .unwrap_or_else(|error| panic!("{file}: {error}"))
        }
    }

    impl Drop for Site {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The files of the web UI of this build. `make wasm-embed` makes the
    /// WASM files, and a test build can be without them, so each WASM file
    /// that the build does not have gets a stand-in.
    fn ui_file(file: &str) -> Option<Cow<'static, [u8]>> {
        let stand_in = || {
            file.starts_with("pkg/")
                .then(|| Cow::Borrowed(&b"stand-in"[..]))
        };
        embedded(file).or_else(stand_in)
    }

    #[test]
    fn an_export_with_no_wasm_files_fails_and_writes_no_file() {
        let site = Site::place("no-wasm");

        let result = export_files(&site.0, |file| {
            embedded(file).filter(|_| !file.starts_with("pkg/"))
        });

        assert!(result.is_err(), "the site cannot operate with no WASM file");
        let error = result.unwrap_err().to_string();
        for file in [
            "pkg/libstealthtech_wasm.js",
            "pkg/libstealthtech_wasm_bg.wasm",
        ] {
            assert!(error.contains(file), "{error}");
        }
        assert!(error.contains("make wasm-embed"), "{error}");
        assert!(!site.0.exists());
    }

    /// The `href` of each stylesheet that a page links.
    fn stylesheets(page: &str) -> Vec<&str> {
        page.split(r#"<link rel="stylesheet" href=""#)
            .skip(1)
            .map(|rest| rest.split('"').next().unwrap())
            .collect()
    }

    #[test]
    fn only_the_doc_pages_load_the_doc_stylesheet() {
        let site = Site::export("doc-stylesheet");

        assert_eq!(stylesheets(&site.text("index.html")), ["style.css"]);
        for page in ["docs/index.html", "docs/protocol-mapping.html"] {
            assert_eq!(
                stylesheets(&site.text(page)),
                ["../style.css", "docs.css"],
                "{page}"
            );
        }
        assert!(site.text("docs/docs.css").contains(".doc-content"));
        assert!(!site.text("style.css").contains(".doc-"));
    }

    async fn get(path: &str) -> Response {
        let page = embed::Page::new(Analytics::Off).unwrap();
        site_handler(page, path.parse().unwrap(), HeaderMap::new()).await
    }

    async fn text(response: Response) -> String {
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        String::from_utf8(body.to_vec()).unwrap()
    }

    #[tokio::test]
    async fn the_server_gives_the_documentation_that_its_page_links() {
        let page = text(get("/").await).await;
        assert!(page.contains(r#"<a class="docs-link" href="/docs/""#));

        let index = get("/docs/").await;
        assert_eq!(index.status(), StatusCode::OK);
        assert_eq!(index.headers()[CONTENT_TYPE], "text/html; charset=utf-8");
        let index = text(index).await;
        assert!(index.contains(r#"href="protocol-mapping.html""#));
        assert_eq!(stylesheets(&index), ["../style.css", "docs.css"]);

        let page = get("/docs/protocol-mapping.html").await;
        assert_eq!(page.status(), StatusCode::OK);
        assert_eq!(page.headers()[CONTENT_TYPE], "text/html; charset=utf-8");
        assert!(text(page).await.contains("<title>Protocol Mapping"));

        let stylesheet = get("/docs/docs.css").await;
        assert_eq!(stylesheet.status(), StatusCode::OK);
        assert_eq!(stylesheet.headers()[CONTENT_TYPE], "text/css");
        assert!(text(stylesheet).await.contains(".doc-content"));

        // A path with no page gives no page of the app in its place
        for path in ["/docs/no-such-page.html", "/docs/no-such-page"] {
            assert_eq!(get(path).await.status(), StatusCode::NOT_FOUND, "{path}");
        }

        // The links of the pages are relative, so the directory needs its `/`
        let directory = get("/docs").await;
        assert_eq!(directory.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(directory.headers()[LOCATION], "/docs/");
    }

    /// The files that the service worker of the site gets at its installation.
    fn worker_files(site: &Site) -> Vec<String> {
        let worker = site.text("sw.js");
        let list = worker
            .lines()
            .find_map(|line| line.strip_prefix("const APP_FILES = "))
            .expect("the worker has its list of files")
            .trim_end_matches(';');
        serde_json::from_str(list).unwrap()
    }

    #[test]
    fn the_service_worker_keeps_the_files_of_the_app_page_and_no_other_file() {
        let site = Site::export("worker-files");
        let files = worker_files(&site);

        for file in [
            "index.html",
            "style.css",
            "shared.js",
            "bluetooth.js",
            "favicon.svg",
            "manifest.json",
        ] {
            assert!(files.iter().any(|kept| kept == file), "{file}");
        }
        for file in &files {
            // The installation of the worker fails if the site does not have
            // one of these files.
            assert!(site.0.join(file).is_file(), "{file}");
            assert!(!file.starts_with("docs/"), "{file}");
            assert_ne!(file, "sw.js");
        }
    }

    /// The `src` of each script file that a page loads.
    fn scripts(page: &str) -> Vec<&str> {
        page.split("<script ")
            .skip(1)
            .filter_map(|tag| {
                let attributes = tag.split('>').next()?;
                attributes.split(r#"src=""#).nth(1)?.split('"').next()
            })
            .collect()
    }

    #[test]
    fn the_service_worker_keeps_each_script_that_the_app_page_loads() {
        let site = Site::export("worker-scripts");
        let page = site.text("index.html");
        let scripts = scripts(&page);
        let files = worker_files(&site);

        assert!(scripts.contains(&"shared.js"), "{scripts:?}");
        for script in scripts {
            assert!(files.iter().any(|kept| kept == script), "{script}");
        }
    }

    #[test]
    fn an_equal_build_gives_an_equal_service_worker() {
        let first = Site::export("worker-first");
        let second = Site::export("worker-second");

        assert_eq!(first.text("sw.js"), second.text("sw.js"));
    }

    /// A browser finds a new deployment only by a change of `sw.js`. An
    /// export cannot change an embedded file, so this test builds the worker
    /// from its own files.
    #[test]
    fn a_changed_app_file_gives_a_different_service_worker() {
        let worker =
            |page: &'static [u8]| service_worker(&[SiteFile::new("index.html", page, true)]);

        assert_ne!(worker(b"<p>one</p>"), worker(b"<p>two</p>"));
    }
}

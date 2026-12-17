//! Web server for browser-based StealthTech remote control.
//!
//! Provides a REST API for device control, a WebSocket endpoint for
//! real-time BLE notification streaming, and an embedded SPA web UI.

mod api;
mod docs;
mod embed;
mod state;
mod ws;

use std::path::Path;

use axum::Router;

/// Start the web server on the given port.
///
/// This is the entry point for the `stealthtech serve` subcommand.
pub async fn run(port: u16) -> anyhow::Result<()> {
    let state = state::AppState::new().await?;

    let app = Router::new()
        .nest("/api", api::routes())
        .route("/ws", axum::routing::get(ws::handler))
        .fallback(embed::static_handler)
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{}", port)).await?;
    println!("StealthTech web UI: http://localhost:{}", port);
    axum::serve(listener, app).await?;
    Ok(())
}

/// Export static Web Bluetooth files to a directory.
///
/// Writes the embedded UI files needed for standalone Web Bluetooth operation
/// (no server required). The output can be opened from `file://` in Chrome
/// or hosted on any static file server.
pub fn export(output: &Path) -> anyhow::Result<()> {
    // Files needed for standalone Web Bluetooth mode
    let files = [
        "style.css",
        "shared.js",
        "bluetooth.js",
        "favicon.svg",
        "manifest.json",
        "robots.txt",
        "sitemap.xml",
        "pkg/libstealthtech_wasm.js",
        "pkg/libstealthtech_wasm_bg.wasm",
    ];

    std::fs::create_dir_all(output)?;

    // Write index.html, stripping the server-only app.js script tag
    let index_raw = embed::StaticFiles::get("index.html")
        .ok_or_else(|| anyhow::anyhow!("index.html not found in embedded files"))?;
    let index_html = String::from_utf8_lossy(index_raw.data.as_ref())
        .lines()
        .filter(|line| !line.contains("<!-- server-only -->"))
        .collect::<Vec<_>>()
        .join("\n");
    let index_html = index_html.replace("<html lang=\"en\">", "<html lang=\"en\" data-export>");
    std::fs::write(output.join("index.html"), index_html)?;
    println!("  index.html");

    for file in &files {
        let path = Path::new(file);
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(output.join(parent))?;
        }

        match embed::StaticFiles::get(file) {
            Some(content) => {
                std::fs::write(output.join(file), content.data.as_ref())?;
                println!("  {}", file);
            }
            None => {
                eprintln!(
                    "  warning: {} not found in embedded files (run `make wasm-embed` first)",
                    file
                );
            }
        }
    }

    // Generate documentation pages from embedded Markdown
    let docs_dir = output.join("docs");
    std::fs::create_dir_all(&docs_dir)?;

    for (filename, content) in docs::render_all() {
        std::fs::write(docs_dir.join(&filename), content)?;
        println!("  docs/{}", filename);
    }

    std::fs::write(docs_dir.join("index.html"), docs::render_index())?;
    println!("  docs/index.html");

    std::fs::write(docs_dir.join(docs::STYLESHEET_FILE), docs::STYLESHEET)?;
    println!("  docs/{}", docs::STYLESHEET_FILE);

    // Overwrite sitemap with version that includes doc pages
    std::fs::write(output.join("sitemap.xml"), docs::generate_sitemap())?;
    println!("  sitemap.xml (updated with docs)");

    println!("\nExported to: {}", output.display());
    println!("Open index.html in Chrome to use Web Bluetooth mode.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// The exported site, in a directory that exists only during one test.
    struct Site(PathBuf);

    impl Site {
        fn export(test: &str) -> Self {
            let name = format!("stealthtech-export-{}-{test}", std::process::id());
            let directory = std::env::temp_dir().join(name);
            let _ = std::fs::remove_dir_all(&directory);
            export(&directory).unwrap();
            Self(directory)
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
}

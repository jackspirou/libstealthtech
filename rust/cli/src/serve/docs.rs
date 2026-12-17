//! Documentation page generation from embedded Markdown files.
//!
//! Embeds the Markdown file of each documentation page at compile time and
//! converts it to a styled HTML page. `stealthtech export` writes the pages to
//! the site, and `stealthtech serve` gives them below `/docs/`. No other file
//! of the `docs/` directory is in the binary.

use axum::http::StatusCode;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::response::{Html, IntoResponse, Redirect, Response};
use pulldown_cmark::{Options, Parser, html};

/// The file name of the stylesheet of the documentation pages, in the
/// directory of the pages.
pub const STYLESHEET_FILE: &str = "docs.css";

/// The stylesheet of the documentation pages.
///
/// Only these pages load it, after the stylesheet of the app, which gives
/// the variables, the theme, and the header.
pub const STYLESHEET: &str = include_str!("docs.css");

/// Metadata and Markdown text for a single documentation page.
struct DocMeta {
    slug: &'static str,
    title: &'static str,
    description: &'static str,
    /// The text of `docs/<slug>.md`.
    markdown: &'static str,
}

/// Ordered registry of all documentation pages.
const DOC_PAGES: &[DocMeta] = &[
    DocMeta {
        slug: "protocol-mapping",
        title: "Protocol Mapping",
        description: "Complete BLE protocol specification — packet formats, command encoding tables, and notification protocol.",
        markdown: include_str!("../../../../docs/protocol-mapping.md"),
    },
    DocMeta {
        slug: "architecture",
        title: "Architecture",
        description: "Crate dependency graph, BLE state machine, GATT discovery flow, and characteristic map.",
        markdown: include_str!("../../../../docs/architecture.md"),
    },
    DocMeta {
        slug: "reverse-engineering",
        title: "Reverse Engineering Guide",
        description: "RE methodology, GATT enumeration, traffic capture, tools, and security considerations.",
        markdown: include_str!("../../../../docs/reverse-engineering.md"),
    },
    DocMeta {
        slug: "firmware-analysis",
        title: "Firmware Analysis",
        description: "MCU binary string analysis, AT command discovery, and hardware architecture from firmware.",
        markdown: include_str!("../../../../docs/firmware-analysis.md"),
    },
    DocMeta {
        slug: "hardware-teardown",
        title: "Hardware Teardown",
        description: "FCC filings, patents, component supply chain, and WiSA wireless architecture.",
        markdown: include_str!("../../../../docs/hardware-teardown.md"),
    },
];

/// Convert Markdown text to HTML.
fn markdown_to_html(markdown: &str) -> String {
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_HEADING_ATTRIBUTES;
    let parser = Parser::new_ext(markdown, options);
    let mut output = String::new();
    html::push_html(&mut output, parser);
    output
}

/// Rewrite inter-doc `.md` links to `.html` in rendered HTML.
fn rewrite_doc_links(html: &str) -> String {
    let mut result = html.to_string();
    for meta in DOC_PAGES {
        let md_link = format!("{}.md", meta.slug);
        let html_link = format!("{}.html", meta.slug);
        result = result.replace(&md_link, &html_link);
    }
    result
}

/// Wrap rendered HTML body in a complete document with styling and navigation.
fn doc_page_html(slug: &str, title: &str, description: &str, body: &str) -> String {
    format!(
        r##"<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{title} — StealthTech Docs</title>
    <meta name="description" content="{description}">
    <link rel="canonical" href="https://stealthtech.app/docs/{slug}.html">
    <meta property="og:title" content="{title} — StealthTech Docs">
    <meta property="og:description" content="{description}">
    <meta property="og:type" content="article">
    <meta property="og:url" content="https://stealthtech.app/docs/{slug}.html">
    <meta property="og:site_name" content="StealthTech">
    <link rel="stylesheet" href="../style.css">
    <link rel="stylesheet" href="{stylesheet}">
    <link rel="icon" href="../favicon.svg" type="image/svg+xml">
    <meta name="theme-color" content="#0071e3" media="(prefers-color-scheme: light)">
    <meta name="theme-color" content="#0a84ff" media="(prefers-color-scheme: dark)">
</head>
<body>
    <header>
        <div class="header-left">
            <a href="/" class="header-home">StealthTech</a>
            <span class="subtitle">Docs</span>
        </div>
        <div class="header-right">
            <a class="docs-link" href="/docs/" title="All documentation">Index</a>
            <a class="github-link" href="https://github.com/jackspirou/libstealthtech" target="_blank" rel="noopener" title="View source on GitHub" aria-label="View source on GitHub">
                <svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>
            </a>
            <button class="header-icon-btn" id="theme-toggle" title="Toggle theme" aria-label="Toggle theme">
                <span id="theme-icon">&#9788;</span>
            </button>
        </div>
    </header>
    <main class="doc-content">
        <article>
{body}
        </article>
    </main>
    <script>
    (function() {{
        var K = "stealthtech-theme", T = ["auto","light","dark"];
        var i = 0;
        // The browser can refuse the storage
        try {{ i = Math.max(0, T.indexOf(localStorage.getItem(K) || "auto")); }} catch (e) {{}}
        function a() {{
            var t = T[i];
            if (t === "auto") document.documentElement.removeAttribute("data-theme");
            else document.documentElement.setAttribute("data-theme", t);
            document.getElementById("theme-icon").textContent = t === "auto" ? "\u2699" : t === "light" ? "\u2600" : "\u263E";
            try {{ localStorage.setItem(K, t); }} catch (e) {{}}
        }}
        a();
        document.getElementById("theme-toggle").addEventListener("click", function() {{ i = (i + 1) % T.length; a(); }});
    }})();
    </script>
</body>
</html>"##,
        title = title,
        description = description,
        slug = slug,
        stylesheet = STYLESHEET_FILE,
        body = body,
    )
}

/// Render all embedded Markdown docs to HTML pages.
///
/// Returns a list of `(filename, html_content)` pairs ready to write to disk.
pub fn render_all() -> Vec<(String, String)> {
    DOC_PAGES
        .iter()
        .map(|meta| (format!("{}.html", meta.slug), render(meta)))
        .collect()
}

/// The HTML page of one documentation page.
fn render(meta: &DocMeta) -> String {
    let body = rewrite_doc_links(&markdown_to_html(meta.markdown));
    doc_page_html(meta.slug, meta.title, meta.description, &body)
}

/// The response of the local server for a path of the documentation, or
/// `None` for each other path.
///
/// The paths are the paths of the exported site, so the links of the pages
/// are correct in the two places. A path below `/docs/` with no page gives
/// `404 Not Found`, not the page of the app.
pub fn response(path: &str) -> Option<Response> {
    if path == "/docs" {
        // The links of the pages are relative, so the directory needs its
        // `/`. Temporary, so that no browser keeps the answer for this port.
        return Some(Redirect::temporary("/docs/").into_response());
    }
    let file = path.strip_prefix("/docs/")?;

    // `no-cache`: a page changes only with the binary, and the client asks
    // each time, so a new binary shows its pages at once.
    let page = |html: String| ([(CACHE_CONTROL, "no-cache")], Html(html)).into_response();
    Some(match file {
        "" | "index.html" => page(render_index()),
        STYLESHEET_FILE => (
            [(CACHE_CONTROL, "no-cache"), (CONTENT_TYPE, "text/css")],
            STYLESHEET,
        )
            .into_response(),
        _ => match DOC_PAGES
            .iter()
            .find(|meta| file.strip_suffix(".html") == Some(meta.slug))
        {
            Some(meta) => page(render(meta)),
            None => StatusCode::NOT_FOUND.into_response(),
        },
    })
}

/// Generate the documentation index page.
pub fn render_index() -> String {
    let mut cards = String::new();
    for meta in DOC_PAGES {
        cards.push_str(&format!(
            r#"        <a class="doc-index-card" href="{slug}.html">
            <h3>{title}</h3>
            <p>{description}</p>
        </a>
"#,
            slug = meta.slug,
            title = meta.title,
            description = meta.description,
        ));
    }

    format!(
        r##"<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Documentation — StealthTech</title>
    <meta name="description" content="Technical documentation for the StealthTech Sound + Charge open-source project — BLE protocol, architecture, firmware analysis, and more.">
    <link rel="canonical" href="https://stealthtech.app/docs/">
    <meta property="og:title" content="Documentation — StealthTech">
    <meta property="og:description" content="Technical documentation for the StealthTech Sound + Charge open-source project.">
    <meta property="og:type" content="website">
    <meta property="og:url" content="https://stealthtech.app/docs/">
    <meta property="og:site_name" content="StealthTech">
    <link rel="stylesheet" href="../style.css">
    <link rel="stylesheet" href="{stylesheet}">
    <link rel="icon" href="../favicon.svg" type="image/svg+xml">
    <meta name="theme-color" content="#0071e3" media="(prefers-color-scheme: light)">
    <meta name="theme-color" content="#0a84ff" media="(prefers-color-scheme: dark)">
</head>
<body>
    <header>
        <div class="header-left">
            <a href="/" class="header-home">StealthTech</a>
            <span class="subtitle">Docs</span>
        </div>
        <div class="header-right">
            <a class="github-link" href="https://github.com/jackspirou/libstealthtech" target="_blank" rel="noopener" title="View source on GitHub" aria-label="View source on GitHub">
                <svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>
            </a>
            <button class="header-icon-btn" id="theme-toggle" title="Toggle theme" aria-label="Toggle theme">
                <span id="theme-icon">&#9788;</span>
            </button>
        </div>
    </header>
    <main class="doc-content">
        <h1>Documentation</h1>
        <p>Technical documentation for the Lovesac Sactionals StealthTech Sound + Charge open-source project. Learn how the BLE protocol works, explore the Rust implementation, and contribute to reverse engineering efforts.</p>
        <div class="doc-index">
{cards}        </div>
    </main>
    <script>
    (function() {{
        var K = "stealthtech-theme", T = ["auto","light","dark"];
        var i = 0;
        // The browser can refuse the storage
        try {{ i = Math.max(0, T.indexOf(localStorage.getItem(K) || "auto")); }} catch (e) {{}}
        function a() {{
            var t = T[i];
            if (t === "auto") document.documentElement.removeAttribute("data-theme");
            else document.documentElement.setAttribute("data-theme", t);
            document.getElementById("theme-icon").textContent = t === "auto" ? "\u2699" : t === "light" ? "\u2600" : "\u263E";
            try {{ localStorage.setItem(K, t); }} catch (e) {{}}
        }}
        a();
        document.getElementById("theme-toggle").addEventListener("click", function() {{ i = (i + 1) % T.length; a(); }});
    }})();
    </script>
</body>
</html>"##,
        stylesheet = STYLESHEET_FILE,
        cards = cards,
    )
}

/// Generate a sitemap.xml that includes the app and all documentation pages.
pub fn generate_sitemap() -> String {
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n  \
         <url>\n    <loc>https://stealthtech.app/</loc>\n    \
         <changefreq>monthly</changefreq>\n    \
         <priority>1.0</priority>\n  \
         </url>\n  \
         <url>\n    <loc>https://stealthtech.app/docs/</loc>\n    \
         <changefreq>monthly</changefreq>\n    \
         <priority>0.8</priority>\n  \
         </url>\n",
    );
    for meta in DOC_PAGES {
        xml.push_str(&format!(
            "  <url>\n    \
             <loc>https://stealthtech.app/docs/{slug}.html</loc>\n    \
             <changefreq>monthly</changefreq>\n    \
             <priority>0.6</priority>\n  \
             </url>\n",
            slug = meta.slug,
        ));
    }
    xml.push_str("</urlset>\n");
    xml
}

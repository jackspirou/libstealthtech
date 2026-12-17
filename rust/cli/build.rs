//! Build the CLI again when the directory of the web UI changes.

fn main() {
    // The build depends on each file that it embeds, but not on the directory
    // of those files. Without this line, a build after the first
    // `make wasm-embed` does not embed the new WASM files.
    println!("cargo:rerun-if-changed=src/serve/static");
}

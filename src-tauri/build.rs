fn main() {
    // Use CARGO_MANIFEST_DIR for reliable absolute path resolution.
    // std::env::current_dir() is NOT reliable in build scripts — Cargo may
    // set CWD to the workspace root, not the crate root.
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let protoc_path = manifest_dir.join("bin").join("protoc.exe");

    // Set PROTOC environment variable for prost-build (used by lance crates)
    std::env::set_var("PROTOC", protoc_path.to_str().unwrap());

    // Set PROTOC_INCLUDE for any .proto imports
    let include_path = manifest_dir.join("include");
    std::env::set_var("PROTOC_INCLUDE", include_path.to_str().unwrap());

    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}

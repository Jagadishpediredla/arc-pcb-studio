fn main() {
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let protoc_path = manifest_dir.join("bin").join("protoc.exe");
    if protoc_path.exists() {
        std::env::set_var("PROTOC", protoc_path.to_str().unwrap());
    }
    let include_path = manifest_dir.join("include");
    if include_path.exists() {
        std::env::set_var("PROTOC_INCLUDE", include_path.to_str().unwrap());
    }

    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=icons/icon.ico");

    // Prevent Windows os error 5 (Access Denied) when tauri_build overwrites copied
    // read-only files inside examples/ under target/<profile>/_up_.
    if let Ok(out_dir) = std::env::var("OUT_DIR") {
        let out_p = std::path::Path::new(&out_dir);
        if let Some(profile_dir) = out_p.ancestors().nth(3) {
            let up_dir = profile_dir.join("_up_");
            if up_dir.exists() {
                fn clear_readonly(dir: &std::path::Path) {
                    if let Ok(rd) = std::fs::read_dir(dir) {
                        for entry in rd.flatten() {
                            let ep = entry.path();
                            if let Ok(meta) = entry.metadata() {
                                let mut perms = meta.permissions();
                                if perms.readonly() {
                                    perms.set_readonly(false);
                                    let _ = std::fs::set_permissions(&ep, perms);
                                }
                                if meta.is_dir() {
                                    clear_readonly(&ep);
                                }
                            }
                        }
                    }
                }
                clear_readonly(&up_dir);
            }
        }
    }

    tauri_build::build()
}

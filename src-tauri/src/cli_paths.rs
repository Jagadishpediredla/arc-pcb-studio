use std::path::{Path, PathBuf};

fn home_dir() -> Option<PathBuf> {
    dirs::home_dir()
}

fn venv_python_bin(venv_dir: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        venv_dir.join("Scripts").join("python.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        venv_dir.join("bin").join("python3")
    }
}

pub fn resolve_arc_python() -> Option<String> {
    if let Some(home) = home_dir() {
        for rel in ["venv", "mcad_env"] {
            let py = venv_python_bin(&home.join(".arc").join(rel));
            if py.is_file() {
                return Some(py.to_string_lossy().to_string());
            }
        }
    }

    #[cfg(target_os = "windows")]
    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        for ver in ["Python313", "Python312", "Python311", "Python310"] {
            let py = Path::new(&local_app)
                .join("Programs")
                .join("Python")
                .join(ver)
                .join("python.exe");
            if py.is_file() {
                return Some(py.to_string_lossy().to_string());
            }
        }
    }

    None
}

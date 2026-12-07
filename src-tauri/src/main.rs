// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// On newer GNOME/Ubuntu systems (e.g. Ubuntu 26.04 with gnome-settings-daemon 50),
/// `antialiasing`, `hinting`, and `rgba-order` were moved out of
/// `org.gnome.settings-daemon.plugins.xsettings` into `.deprecated`, which causes
/// WebKitGTK/GTK3 to abort at startup. Prepend a compiled compatibility schema
/// via both `GSETTINGS_SCHEMA_DIR` and `XDG_DATA_DIRS` before GTK initializes.
#[cfg(target_os = "linux")]
fn ensure_xsettings_schema() {
    if std::env::var_os("WDOS_KEEP_GSETTINGS_SCHEMA_DIR").is_some() {
        return;
    }

    const COMPILED: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/gschemas.compiled"));
    let base_dir = std::env::var_os("XDG_RUNTIME_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("wdos-gschemas");
    let schemas_dir = base_dir.join("glib-2.0").join("schemas");

    if std::fs::create_dir_all(&schemas_dir).is_err() {
        return;
    }

    for dir in [&base_dir, &schemas_dir] {
        let target = dir.join("gschemas.compiled");
        let up_to_date = std::fs::read(&target).map_or(false, |bytes| bytes == COMPILED);
        if !up_to_date && std::fs::write(&target, COMPILED).is_err() {
            return;
        }
    }

    // Override any inherited `GSETTINGS_SCHEMA_DIR` (e.g. from a snap/IDE
    // terminal) that may point to a directory without the compatibility keys.
    std::env::set_var("GSETTINGS_SCHEMA_DIR", &schemas_dir);

    // Also prepend `base_dir` to `XDG_DATA_DIRS` in case a child process
    // clears `GSETTINGS_SCHEMA_DIR` and falls back to XDG data directories.
    let mut xdg = vec![base_dir];
    if let Some(existing) = std::env::var_os("XDG_DATA_DIRS") {
        xdg.extend(std::env::split_paths(&existing));
    } else {
        xdg.push(std::path::PathBuf::from("/usr/local/share"));
        xdg.push(std::path::PathBuf::from("/usr/share"));
    }
    if let Ok(joined) = std::env::join_paths(xdg) {
        std::env::set_var("XDG_DATA_DIRS", joined);
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    ensure_xsettings_schema();

    wdos_desktop_lib::run()
}

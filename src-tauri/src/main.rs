// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// On newer GNOME/Ubuntu systems (e.g. Ubuntu 26.04 with gnome-settings-daemon 50),
/// `antialiasing`, `hinting`, and `rgba-order` were moved out of
/// `org.gnome.settings-daemon.plugins.xsettings` into `.deprecated`, which causes
/// WebKitGTK/GTK3 to abort at startup. Prepend a compiled compatibility schema
/// when `GSETTINGS_SCHEMA_DIR` is not already set.
#[cfg(target_os = "linux")]
fn ensure_xsettings_schema() {
    if std::env::var_os("GSETTINGS_SCHEMA_DIR").is_some() {
        return;
    }
    const COMPILED: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/gschemas.compiled"));
    let dir = std::env::temp_dir().join("wdos-gschemas");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let target = dir.join("gschemas.compiled");
    let up_to_date = std::fs::read(&target).map_or(false, |bytes| bytes == COMPILED);
    if !up_to_date && std::fs::write(&target, COMPILED).is_err() {
        return;
    }
    std::env::set_var("GSETTINGS_SCHEMA_DIR", dir);
}

fn main() {
    #[cfg(target_os = "linux")]
    ensure_xsettings_schema();

    wdos_desktop_lib::run()
}

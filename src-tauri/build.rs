use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rerun-if-changed=linux");
        let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
        let status = Command::new("glib-compile-schemas")
            .arg("--targetdir")
            .arg(&out_dir)
            .arg("linux")
            .status()
            .expect("failed to run glib-compile-schemas (install libglib2.0-dev-bin)");
        assert!(status.success(), "glib-compile-schemas failed");
    }

    // Every command the app registers, declared so that each needs a
    // permission (`allow-<command>`) before a window may call it. Without this
    // list every registered command is open to every window; with it, a
    // capability in `capabilities/` grants a window only what it uses.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "host_info",
            "clipboard_read_text",
            "clipboard_write_text",
            "audio_sleep_snapshot",
            "audio_sleep_ack",
            "fs_get_root",
            "fs_set_root",
            "fs_stat",
            "fs_list",
            "fs_read_text",
            "fs_write_text",
            "fs_read_bytes",
            "fs_write_bytes",
            "fs_mkdir",
            "fs_remove",
            "home_choose",
            "home_current",
            "home_release",
            "open_manual",
            "open_next",
            "http_request",
            "http_request_no_redirect",
            "http_stream",
            "http_stream_no_redirect",
            "http_cancel",
            "sql_open",
            "sql_run",
            "sql_next",
            "sql_end",
            "sql_close",
            "proc_start",
            "proc_write",
            "proc_close_input",
            "proc_read",
            "proc_status",
            "proc_wait",
            "proc_kill",
            "proc_close",
        ]),
    ))
    .expect("failed to run tauri-build");
}

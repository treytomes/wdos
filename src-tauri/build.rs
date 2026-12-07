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

    tauri_build::build();
}

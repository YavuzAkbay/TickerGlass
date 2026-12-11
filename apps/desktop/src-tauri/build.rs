fn main() {
    // Declaring the app commands gives each one a permission (`allow-<name>`), so a window only
    // gets the commands its capability names (see capabilities/).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_status",
            "show_logs",
            "retry_start",
            "save_file",
            "get_desktop_prefs",
            "set_desktop_prefs",
            "open_chooser",
            "use_local_instead",
            "get_chooser_state",
            "choose_mode",
            "cancel_chooser",
            "test_server",
            "open_mode_chooser",
            "check_update",
            "install_update",
            "view_action",
        ]),
    ))
    .expect("failed to run the Tauri build script");
}

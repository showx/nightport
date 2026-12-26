fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "list_hosts",
        "load_terminal_settings",
        "save_terminal_settings",
        "save_host",
        "set_host_favorite",
        "delete_host",
        "open_session",
        "forget_host_key",
        "reply_prompt",
        "close_session",
        "resize_session",
        "write_session",
        "ack_session",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("build NightPort resources and permissions");
}

mod external;
mod secure;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            external::open_external,
            secure::secure_is_available,
            secure::secure_encrypt,
            secure::secure_decrypt,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run TarnVeil Tauri");
}

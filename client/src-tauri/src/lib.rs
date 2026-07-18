mod external;
mod secure;
mod updater;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            external::open_external,
            secure::secure_is_available,
            secure::secure_encrypt,
            secure::secure_decrypt,
            updater::download_and_install_update,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run TarnVeil Tauri");
}

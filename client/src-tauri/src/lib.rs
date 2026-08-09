mod external;
mod notify;
mod secure;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            // Окно плашки поднимаем скрытым сразу: созданное «по требованию» не успело бы
            // загрузить страницу к моменту показа, и первое уведомление вышло бы пустым.
            notify::create(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            external::open_external,
            notify::notify_show,
            notify::notify_hide,
            notify::notify_action,
            notify::notify_focus_main,
            secure::secure_is_available,
            secure::secure_encrypt,
            secure::secure_decrypt,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run TarnVeil Tauri");
}

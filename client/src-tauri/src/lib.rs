mod external;
mod notify;
mod secure;
mod smartnet;
mod trust;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("smartnet", smartnet::protocol)
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let root=if cfg!(debug_assertions) {
                std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../smartnet-native-assets")
            } else { tauri::Manager::path(app).resource_dir()?.join("smartnet-native") };
            tauri::Manager::manage(app,smartnet::NativeState::new(root));
            // Окно плашки поднимаем скрытым сразу: созданное «по требованию» не успело бы
            // загрузить страницу к моменту показа, и первое уведомление вышло бы пустым.
            notify::create(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            smartnet::smartnet_native_open,
            smartnet::smartnet_native_close,
            external::open_external,
            notify::notify_show,
            notify::notify_hide,
            notify::notify_action,
            notify::notify_focus_main,
            secure::secure_is_available,
            secure::secure_encrypt,
            secure::secure_decrypt,
        ])
        .on_page_load(|webview,payload| {
            if webview.label()=="main" && payload.event()==tauri::webview::PageLoadEvent::Started {
                if let Some(state)=tauri::Manager::try_state::<smartnet::NativeState>(webview) { state.close_all(); }
            }
        })
        .on_window_event(|window,event| {
            if window.label()=="main" && matches!(event,tauri::WindowEvent::Destroyed) {
                if let Some(state)=tauri::Manager::try_state::<smartnet::NativeState>(window) { state.close_all(); }
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to run TarnVeil Tauri");
}

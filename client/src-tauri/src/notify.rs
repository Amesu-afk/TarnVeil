// Своё окно уведомления — как в Telegram и Discord, вместо системной плашки Windows.
//
// Зачем не системная: у неё нет ни аватарки собеседника, ни поля ответа, ни кнопки
// «Прочитано», и клик по ней ничего не открывает (в десктопной части плагина
// уведомлений обработчик активации не подключён вовсе). Своё окно — это тот же
// интерфейс, что и в приложении, поверх остальных окон.
//
// Окно создаётся ОДИН раз при старте и живёт скрытым: если создавать его на каждое
// сообщение, страница внутри не успеет загрузиться к моменту показа, и первое
// уведомление окажется пустым.
//
// Действия (ответ, «прочитано», открыть) окно НЕ выполняет само: оно пересылает их в
// главное окно. Там уже есть и сессия, и ключи переписки — дублировать их во втором
// окне значило бы держать вторую копию всего этого.

use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder,
};

const LABEL: &str = "notify";
const MARGIN: f64 = 16.0;

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(LABEL).is_some() {
        return Ok(());
    }
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#/notify".into()))
        .title("TarnVeil")
        .inner_size(360.0, 200.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        // Окно не должно перехватывать фокус: человек печатает в другом приложении, и
        // выехавшая плашка не имеет права красть у него клавиатуру.
        .focused(false)
        .visible(false)
        .build()?;
    Ok(())
}

// Рабочая область экрана — это НЕ весь экран: снизу панель задач, и плашка,
// поставленная по краю монитора, залезла бы под неё.
#[cfg(windows)]
fn work_area() -> Option<(f64, f64, f64, f64)> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETWORKAREA, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };
    let mut rect = RECT::default();
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut rect as *mut RECT as *mut _),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    if ok.is_ok() {
        Some((
            rect.left as f64,
            rect.top as f64,
            rect.right as f64,
            rect.bottom as f64,
        ))
    } else {
        None
    }
}

#[cfg(not(windows))]
fn work_area() -> Option<(f64, f64, f64, f64)> {
    None
}

/// Показать плашку: подогнать размер под содержимое, поставить в правый нижний угол
/// рабочей области и отдать окну данные.
#[tauri::command]
pub fn notify_show(
    app: AppHandle,
    window: tauri::WebviewWindow,
    payload: serde_json::Value,
    width: f64,
    height: f64,
) -> Result<(), String> {
    // Плашку заказывает главное окно; размеры ограничены разумным диапазоном —
    // вызов приходит из webview, а окно always_on_top и без рамок.
    if !crate::trust::trusted_main(&window) {
        return Err("Недоверенный вызов".to_string());
    }
    if !(200.0..=800.0).contains(&width) || !(80.0..=800.0).contains(&height) {
        return Err("Недопустимый размер плашки".to_string());
    }
    let window = app
        .get_webview_window(LABEL)
        .ok_or_else(|| "Окно уведомления не создано".to_string())?;

    window
        .set_size(LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;

    let scale = window.scale_factor().unwrap_or(1.0);
    if let Some((_, _, right, bottom)) = work_area() {
        // Рабочая область приходит в физических точках, а размер плашки задаём в
        // логических — приводим к одной системе, иначе на мониторе с масштабом 125%
        // окно уезжает мимо угла.
        let x = right / scale - width - MARGIN;
        let y = bottom / scale - height - MARGIN;
        window
            .set_position(LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
    }

    app.emit_to(LABEL, "notify:data", payload)
        .map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    // Поверх всех выставляем при каждом показе: другое окно могло с тех пор
    // перекрыть нашу плашку.
    window.set_always_on_top(true).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn notify_hide(app: AppHandle, caller: tauri::WebviewWindow) -> Result<(), String> {
    if !crate::trust::trusted_main(&caller) {
        return Err("Недоверенный вызов".to_string());
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        window.hide().map_err(|e| e.to_string())?;
        // Содержимое сбрасываем вместе со скрытием: иначе при следующем показе кадр-другой
        // видно прошлое уведомление — например, звонок, который давно отбили.
        let _ = app.emit_to(LABEL, "notify:clear", ());
    }
    Ok(())
}

/// Действие из плашки — пересылаем в главное окно, оно умеет их выполнять.
/// Принимается только из окна-плашки и только по белой схеме
/// (trust::toast_action_ok): главное окно исполняет этот payload как действие
/// пользователя (ответ в личку, «прочитано», открыть), отдавать на вход
/// произвольный JSON нельзя было ни при какой модели доверия.
#[tauri::command]
pub fn notify_action(
    app: AppHandle,
    caller: tauri::WebviewWindow,
    action: serde_json::Value,
) -> Result<(), String> {
    if !crate::trust::trusted_notify(&caller) {
        return Err("Недоверенный вызов".to_string());
    }
    if !crate::trust::toast_action_ok(&action) {
        return Err("Недопустимое действие плашки".to_string());
    }
    app.emit_to("main", "notify:action", action)
        .map_err(|e| e.to_string())
}

/// Поднять главное окно (клик по плашке): развернуть, если свёрнуто, и дать фокус.
#[tauri::command]
pub fn notify_focus_main(app: AppHandle, caller: tauri::WebviewWindow) -> Result<(), String> {
    if !crate::trust::trusted_notify(&caller) {
        return Err("Недоверенный вызов".to_string());
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

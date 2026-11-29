// Критерий «кому из webview разрешено дёргать привилегированные команды».
//
// Electron для того же держит isTrustedRenderer (main.cjs): главный фрейм + свой URL.
// Здесь — тот же смысл: окно обязано идти из нашего бандла (или vite в dev), а не из
// произвольной страницы, на которую мог увести navigation/подменный iframe. Проверка
// одна на все команды, чтобы не разъезжалась (в smartnet когда-то жила своя).

use tauri::WebviewWindow;

pub fn allowed_origin(origin: &str) -> bool {
    origin == "http://tauri.localhost"
        || origin == "tauri://localhost"
        || cfg!(debug_assertions) && origin == "http://127.0.0.1:5173"
}

/// Окно того же приложения (любое из бандла) — годится для show/hide плашки и внешних ссылок.
pub fn trusted_window(window: &WebviewWindow) -> bool {
    window
        .url()
        .is_ok_and(|url| allowed_origin(&url.origin().ascii_serialization()))
}

/// Главное окно — единственное, где есть сессия и ключи переписки: ему принадлежат
/// secure_* (DPAPI-мост) и показ/скрытие плашки.
pub fn trusted_main(window: &WebviewWindow) -> bool {
    window.label() == "main" && trusted_window(window)
}

/// Окно-плашка — единственное, откуда приходят действия уведомления.
pub fn trusted_notify(window: &WebviewWindow) -> bool {
    window.label() == "notify" && trusted_window(window)
}

/// Строгая белая схема payload'а notify_action: плашка — окно с меньшими правами,
/// а главное окно интерпретирует её сообщение как действие пользователя
/// (ответ, «прочитано», открыть). Неизвестные поля и типы — отказ.
pub fn toast_action_ok(value: &serde_json::Value) -> bool {
    let Some(map) = value.as_object() else { return false };
    let mut saw_action = false;
    for (key, field) in map {
        match key.as_str() {
            "action" => {
                let ok = matches!(
                    field.as_str(),
                    Some("reply") | Some("read") | Some("open") | Some("accept") | Some("decline")
                );
                if !ok {
                    return false;
                }
                saw_action = true;
            }
            "userId" => {
                let ok = field
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && s.len() <= 64);
                if !ok {
                    return false;
                }
            }
            "text" => {
                if !field.as_str().is_some_and(|s| s.chars().count() <= 2000) {
                    return false;
                }
            }
            "thread" => {
                if !field
                    .as_str()
                    .is_some_and(|s| s == "main" || s == "secret")
                {
                    return false;
                }
            }
            _ => return false,
        }
    }
    saw_action
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn allowed_origins_are_ours_only() {
        assert!(allowed_origin("tauri://localhost"));
        assert!(allowed_origin("http://tauri.localhost"));
        assert!(!allowed_origin("https://evil.example"));
        assert!(!allowed_origin("http://127.0.0.1:9"));
    }

    #[test]
    fn toast_action_schema_is_white_listed() {
        assert!(toast_action_ok(&json!({
            "action": "reply", "userId": "cm_x", "text": "ок", "thread": "main"
        })));
        assert!(toast_action_ok(&json!({
            "action": "open", "userId": "cm_x", "text": "", "thread": "secret"
        })));
        // неизвестное действие / чужое поле / не-строки — отказ
        assert!(!toast_action_ok(&json!({ "action": "exec", "userId": "cm_x" })));
        assert!(!toast_action_ok(&json!({ "action": "read", "userId": "cm_x", "cmd": "x" })));
        assert!(!toast_action_ok(&json!({ "userId": "cm_x" })));
        assert!(!toast_action_ok(&json!({ "action": "read", "userId": 42 })));
        assert!(!toast_action_ok(&json!({ "action": "read", "userId": "cm_x", "text": 1 })));
    }
}

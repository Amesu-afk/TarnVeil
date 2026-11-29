// Открытие внешних ссылок в системном браузере — зеркало shell.openExternal из
// Electron (setWindowOpenHandler в main.cjs). WebView2 в Tauri по умолчанию просто
// глотает target="_blank" и window.open (проверено живьём), поэтому клики по внешним
// ссылкам перехватывает client/src/lib/externalLinks.ts и шлёт сюда.
// Только http/https: страница не должна уметь запускать произвольные программы.
// Команда принимает окно-источник: из доверенного webview приложения (см. trust.rs),
// иначе любое окно, получившее capability, дергало бы ShellExecuteW напрямую.

#[tauri::command]
pub fn open_external(window: tauri::WebviewWindow, url: String) -> Result<(), String> {
    if !crate::trust::trusted_window(&window) {
        return Err("Недоверенный вызов".to_string());
    }
    external_url_ok(&url)?;
    open_in_default_browser(&url)
}

/// Чистая проверка схемы — вынесена, чтобы юнит-тесты били её без окна.
pub fn external_url_ok(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|_| "Некорректная ссылка".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Разрешены только http/https-ссылки".to_string());
    }
    Ok(())
}

#[cfg(windows)]
fn open_in_default_browser(url: &str) -> Result<(), String> {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let url_utf16 = HSTRING::from(url);
    // ShellExecuteW возвращает HINSTANCE > 32 при успехе (легаси-контракт WinAPI)
    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(url_utf16.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize > 32 {
        Ok(())
    } else {
        Err("Не удалось открыть ссылку в браузере".to_string())
    }
}

#[cfg(not(windows))]
fn open_in_default_browser(_url: &str) -> Result<(), String> {
    Err("Открытие ссылок реализовано только для Windows".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_web_schemes() {
        assert!(external_url_ok("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(external_url_ok("ms-settings:display").is_err());
        assert!(external_url_ok("javascript:alert(1)").is_err());
        assert!(external_url_ok("не ссылка").is_err());
        assert!(external_url_ok("https://tarnveil.ru/ok").is_ok());
    }
}

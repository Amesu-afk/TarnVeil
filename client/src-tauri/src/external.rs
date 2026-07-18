// Открытие внешних ссылок в системном браузере — зеркало shell.openExternal из
// Electron (setWindowOpenHandler в main.cjs). WebView2 в Tauri по умолчанию просто
// глотает target="_blank" и window.open (проверено живьём), поэтому клики по внешним
// ссылкам перехватывает client/src/lib/externalLinks.ts и шлёт сюда.
// Только http/https: страница не должна уметь запускать произвольные программы.

#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "Некорректная ссылка".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Разрешены только http/https-ссылки".to_string());
    }
    open_in_default_browser(&url)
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
        assert!(open_external("file:///C:/Windows/System32/calc.exe".into()).is_err());
        assert!(open_external("ms-settings:display".into()).is_err());
        assert!(open_external("javascript:alert(1)".into()).is_err());
        assert!(open_external("не ссылка".into()).is_err());
    }
}

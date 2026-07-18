// Скачивание и запуск установщика обновления — зеркало update-download-install из
// client/electron/main.cjs. Качает Rust (у страницы нет прав писать на диск и запускать
// exe), прогресс шлёт событием update-download-progress, после запуска установщика
// приложение закрывается само. Отличие от Electron: сверяем SHA-256 из манифеста
// desktop-release.json — скачанный файл обязан совпасть байт-в-байт.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::Read;
use tauri::{AppHandle, Emitter};

// Единственный хост, с которого разрешено качать обновления (тот же PROD_API, что и в
// клиенте): рендерер передаёт URL, и без проверки скомпрометированная страница могла бы
// попросить нас скачать и запустить произвольный exe.
const UPDATE_HOST: &str = "tarnveil.ru";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    percent: u32,
    bytes_downloaded: u64,
    total_bytes: u64,
}

fn validate_update_url(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|_| "Некорректный адрес обновления".to_string())?;
    if parsed.scheme() != "https" || parsed.host_str() != Some(UPDATE_HOST) {
        return Err(format!("Обновления разрешены только с {UPDATE_HOST}"));
    }
    Ok(())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// Блокирующая загрузка с прогрессом — зовётся из spawn_blocking, чтобы не вешать IPC.
fn download(app: &AppHandle, url: &str) -> Result<Vec<u8>, String> {
    let response = ureq::get(url)
        .call()
        .map_err(|e| format!("Не удалось скачать обновление: {e}"))?;
    let total_bytes: u64 = response
        .header("Content-Length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);

    let mut reader = response.into_reader();
    let mut data: Vec<u8> = Vec::with_capacity(total_bytes as usize);
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let read = reader
            .read(&mut chunk)
            .map_err(|e| format!("Обрыв загрузки обновления: {e}"))?;
        if read == 0 {
            break;
        }
        data.extend_from_slice(&chunk[..read]);
        let bytes_downloaded = data.len() as u64;
        let percent = if total_bytes > 0 {
            ((bytes_downloaded * 100) / total_bytes).min(100) as u32
        } else {
            0
        };
        let _ = app.emit(
            "update-download-progress",
            DownloadProgress { percent, bytes_downloaded, total_bytes },
        );
    }
    Ok(data)
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    url: String,
    sha256: String,
) -> Result<(), String> {
    validate_update_url(&url)?;
    let expected = sha256.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("В манифесте нет корректной SHA-256 для Tauri-сборки".to_string());
    }

    let app_for_download = app.clone();
    let url_for_download = url.clone();
    let data = tauri::async_runtime::spawn_blocking(move || download(&app_for_download, &url_for_download))
        .await
        .map_err(|e| format!("Загрузка прервана: {e}"))??;

    let actual = hex(&Sha256::digest(&data));
    if actual != expected {
        return Err("Хэш скачанного файла не совпадает с манифестом — установка отменена".to_string());
    }

    let installer_path = std::env::temp_dir().join("tarnveil-tauri-setup.exe");
    std::fs::write(&installer_path, &data)
        .map_err(|e| format!("Не удалось сохранить установщик: {e}"))?;
    std::process::Command::new(&installer_path)
        .spawn()
        .map_err(|e| format!("Не удалось запустить установщик: {e}"))?;

    // Установщик запущен — закрываем приложение, иначе он не сможет перезаписать наши
    // файлы. Небольшая пауза, чтобы ответ этого invoke успел долететь до страницы.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(800));
        app.exit(0);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_prod_host_allowed() {
        assert!(validate_update_url("https://tarnveil.ru/download/tarnveil-tauri-setup.exe").is_ok());
        assert!(validate_update_url("http://tarnveil.ru/download/x.exe").is_err(), "http запрещён");
        assert!(validate_update_url("https://evil.example.com/x.exe").is_err(), "чужой хост запрещён");
        assert!(validate_update_url("https://tarnveil.ru.evil.com/x.exe").is_err(), "поддомен-обманка запрещена");
        assert!(validate_update_url("file:///C:/x.exe").is_err());
        assert!(validate_update_url("не url").is_err());
    }

    #[test]
    fn hex_encodes_lowercase() {
        assert_eq!(hex(&[0x00, 0xab, 0xff]), "00abff");
    }
}

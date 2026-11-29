// Защита приватного ключа E2EE «в покое» — зеркало Electron safeStorage.
// Шифруем DPAPI (CryptProtectData): ключ привязан к Windows-аккаунту пользователя,
// расшифровать блоб на другой машине или из-под другого пользователя нельзя.
// Сам блоб живёт в IndexedDB страницы (см. client/src/lib/e2ee.ts) — как и в Electron.

use base64::{engine::general_purpose::STANDARD as B64, Engine};

// Команды шифрования ключевого материала доступны ТОЛЬКО главному окну приложения
// (то же правило, что isTrustedRenderer в electron/main.cjs): окно-плашка и любой
// другой webview не должны получать даже DPAPI-оракул шифрования/дешифрования.
// Ядро вынесено без window — так его продолжают бить юнит-тесты ниже.
fn encrypt_text(plaintext: String) -> Result<String, String> {
    let protected = dpapi::protect(plaintext.as_bytes())?;
    Ok(B64.encode(protected))
}

fn decrypt_text(ciphertext: String) -> Result<String, String> {
    let raw = B64
        .decode(ciphertext.trim())
        .map_err(|_| "Повреждённый зашифрованный блок (не base64)".to_string())?;
    let plain = dpapi::unprotect(&raw)?;
    String::from_utf8(plain).map_err(|_| "Расшифрованные данные не являются текстом".to_string())
}

#[tauri::command]
pub fn secure_is_available(window: tauri::WebviewWindow) -> bool {
    cfg!(windows) && crate::trust::trusted_main(&window)
}

#[tauri::command]
pub fn secure_encrypt(window: tauri::WebviewWindow, plaintext: String) -> Result<String, String> {
    if !crate::trust::trusted_main(&window) {
        return Err("Недоверенный вызов защищённого хранилища".to_string());
    }
    encrypt_text(plaintext)
}

#[tauri::command]
pub fn secure_decrypt(window: tauri::WebviewWindow, ciphertext: String) -> Result<String, String> {
    if !crate::trust::trusted_main(&window) {
        return Err("Недоверенный вызов защищённого хранилища".to_string());
    }
    decrypt_text(ciphertext)
}

#[cfg(windows)]
mod dpapi {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };

    // Дополнительная энтропия привязывает шифртекст к приложению: процесс того же
    // пользователя без этой константы блоб не расшифрует (так же делает Chromium).
    const ENTROPY: &[u8] = b"TarnVeil E2EE key protection v1";

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        }
    }

    // Забрать байты из блоба, выделенного системой, и освободить его память.
    unsafe fn take_output(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(out.pbData.cast())));
        bytes
    }

    pub fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(plain);
        let entropy = blob(ENTROPY);
        let mut output = CRYPT_INTEGER_BLOB::default();
        unsafe {
            CryptProtectData(
                &input,
                None,
                Some(&entropy),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
            .map_err(|e| format!("DPAPI encrypt: {e}"))?;
            Ok(take_output(output))
        }
    }

    pub fn unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
        let input = blob(cipher);
        let entropy = blob(ENTROPY);
        let mut output = CRYPT_INTEGER_BLOB::default();
        unsafe {
            CryptUnprotectData(
                &input,
                None,
                Some(&entropy),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
            .map_err(|e| format!("DPAPI decrypt: {e}"))?;
            Ok(take_output(output))
        }
    }
}

#[cfg(not(windows))]
mod dpapi {
    // Проект собирается только под Windows; на других ОС честно отказываем —
    // e2ee.ts в этом случае откажется сохранять ключ без защиты.
    pub fn protect(_plain: &[u8]) -> Result<Vec<u8>, String> {
        Err("DPAPI доступен только на Windows".to_string())
    }
    pub fn unprotect(_cipher: &[u8]) -> Result<Vec<u8>, String> {
        Err("DPAPI доступен только на Windows".to_string())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn roundtrip() {
        let secret = "{\"kty\":\"EC\",\"crv\":\"P-256\",\"d\":\"тест-ключ\"}";
        let encrypted = encrypt_text(secret.to_string()).expect("encrypt");
        assert_ne!(encrypted, secret, "шифртекст не должен совпадать с исходником");
        let decrypted = decrypt_text(encrypted).expect("decrypt");
        assert_eq!(decrypted, secret);
    }

    #[test]
    fn tampered_blob_fails() {
        let encrypted = encrypt_text("secret".to_string()).expect("encrypt");
        let mut raw = B64.decode(encrypted).unwrap();
        let mid = raw.len() / 2;
        raw[mid] ^= 0xff;
        let tampered = B64.encode(raw);
        assert!(decrypt_text(tampered).is_err(), "испорченный блоб обязан не расшифроваться");
    }

    #[test]
    fn garbage_is_rejected() {
        assert!(decrypt_text("не base64!!!".to_string()).is_err());
        assert!(decrypt_text(B64.encode(b"random bytes")).is_err());
    }
}

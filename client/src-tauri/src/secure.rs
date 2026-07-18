// Защита приватного ключа E2EE «в покое» — зеркало Electron safeStorage.
// Шифруем DPAPI (CryptProtectData): ключ привязан к Windows-аккаунту пользователя,
// расшифровать блоб на другой машине или из-под другого пользователя нельзя.
// Сам блоб живёт в IndexedDB страницы (см. client/src/lib/e2ee.ts) — как и в Electron.

use base64::{engine::general_purpose::STANDARD as B64, Engine};

#[tauri::command]
pub fn secure_is_available() -> bool {
    cfg!(windows)
}

#[tauri::command]
pub fn secure_encrypt(plaintext: String) -> Result<String, String> {
    let protected = dpapi::protect(plaintext.as_bytes())?;
    Ok(B64.encode(protected))
}

#[tauri::command]
pub fn secure_decrypt(ciphertext: String) -> Result<String, String> {
    let raw = B64
        .decode(ciphertext.trim())
        .map_err(|_| "Повреждённый зашифрованный блок (не base64)".to_string())?;
    let plain = dpapi::unprotect(&raw)?;
    String::from_utf8(plain).map_err(|_| "Расшифрованные данные не являются текстом".to_string())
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
    // e2ee.ts в этом случае откатится на хранение ключа без шифрования (как в вебе).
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
        let encrypted = secure_encrypt(secret.to_string()).expect("encrypt");
        assert_ne!(encrypted, secret, "шифртекст не должен совпадать с исходником");
        let decrypted = secure_decrypt(encrypted).expect("decrypt");
        assert_eq!(decrypted, secret);
    }

    #[test]
    fn tampered_blob_fails() {
        let encrypted = secure_encrypt("secret".to_string()).expect("encrypt");
        let mut raw = B64.decode(encrypted).unwrap();
        let mid = raw.len() / 2;
        raw[mid] ^= 0xff;
        let tampered = B64.encode(raw);
        assert!(secure_decrypt(tampered).is_err(), "испорченный блоб обязан не расшифроваться");
    }

    #[test]
    fn garbage_is_rejected() {
        assert!(secure_decrypt("не base64!!!".to_string()).is_err());
        assert!(secure_decrypt(B64.encode(b"random bytes")).is_err());
    }
}

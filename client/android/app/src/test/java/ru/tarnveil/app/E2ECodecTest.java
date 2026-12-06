package ru.tarnveil.app;

import static org.junit.Assert.assertEquals;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.Test;

public class E2ECodecTest {
    @Test
    public void decryptsWebCryptoEcdhAesGcmVector() throws Exception {
        byte[] privateKey = Base64.getDecoder().decode(
            "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgvVRspM8HnSEBTkOAsysEY68p5d/lvyVifdNkXP+y60ehRANCAARtgfa75/kNNz+Lt3Tv2joeby7X+J8badO2VAHVlKxWu3lb57lQnr3qcs3Ef+JhSVc1u23hKD6juStCrUMmT2O6"
        );
        byte[] peerPublic = Base64.getDecoder().decode(
            "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEbc9mAKd5eYHF1llF9pW718gGDmrwNu8aJY1x4Js6Xu6Y0sIIYxQrE9uozz9tiI6pAGZlIloyPLHR7RUbjYwgBg=="
        );
        byte[] ciphertext = Base64.getDecoder().decode(
            "AAECAwQFBgcICQoLlWDwu8yW0kV/BrHeuw5xOWoPSDoBEcuXIA6kraeNCGvdFVvrpVRso3UsEA=="
        );

        byte[] plaintext = E2ECodec.decrypt(
            E2ECodec.privateKey(privateKey),
            E2ECodec.publicKey(peerPublic),
            ciphertext
        );
        assertEquals("Привет из WebCrypto", new String(plaintext, StandardCharsets.UTF_8));
    }

    // Тот же срез стека, но формат v2 (iv|fp|ct+tag, AAD «tarnveil-dm:aad:v2|main|»+fp).
    // Вектор выпущен WebCrypto (node) — тест подтверждает, что Android-реализация
    // спеки (включая собственный base64 фингерпринта) байт-в-байт совпадает с браузером.
    @Test
    public void decryptsWebCryptoEcdhAesGcmV2Vector() throws Exception {
        byte[] privateKey = Base64.getDecoder().decode(
            "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQglOUUktBwjCsYWYbHKE49MPcBRNwARR1ckvpxWd/ZUCqhRANCAAQTsaQgy0VGAzJnZm2JGjQKMROoBBKBmUzje/iPE5Nv/Zr9AfCcwhU7UewRFfPDiZi3E6ee9IJ69WzASCDs3vnG"
        );
        byte[] peerPublic = Base64.getDecoder().decode(
            "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEfWn8h7I2PKrU0VZQ1gJgeZ8k6g7M3/EqiMloJB47OqcZ21Z0JUOmKhIcTSgXl4KhJ2kKK+qCPLMRSse8pPzpkw=="
        );
        byte[] envelope = Base64.getDecoder().decode(
            "AAECAwQFBgcICQoLoLD/nEz0PbexcZeABjpe+KccGk3mC58/bsGjc+BoHK/ovn+rBoVlpsYlT2RMxk7IixI="
        );

        byte[] plaintext = E2ECodec.decryptV2(
            E2ECodec.privateKey(privateKey),
            E2ECodec.publicKey(peerPublic),
            envelope
        );
        assertEquals("Привет v2 из WebCrypto", new String(plaintext, StandardCharsets.UTF_8));
    }

    @Test
    public void encryptV2RoundTripsThroughDecryptV2() throws Exception {
        byte[] privateKey = Base64.getDecoder().decode(
            "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQglOUUktBwjCsYWYbHKE49MPcBRNwARR1ckvpxWd/ZUCqhRANCAAQTsaQgy0VGAzJnZm2JGjQKMROoBBKBmUzje/iPE5Nv/Zr9AfCcwhU7UewRFfPDiZi3E6ee9IJ69WzASCDs3vnG"
        );
        byte[] peerPublic = Base64.getDecoder().decode(
            "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEfWn8h7I2PKrU0VZQ1gJgeZ8k6g7M3/EqiMloJB47OqcZ21Z0JUOmKhIcTSgXl4KhJ2kKK+qCPLMRSse8pPzpkw=="
        );

        byte[] envelope = E2ECodec.encryptV2(
            E2ECodec.privateKey(privateKey),
            E2ECodec.publicKey(peerPublic),
            "Ответ с Android в v2"
        );
        byte[] plaintext = E2ECodec.decryptV2(
            E2ECodec.privateKey(privateKey),
            E2ECodec.publicKey(peerPublic),
            envelope
        );
        assertEquals("Ответ с Android в v2", new String(plaintext, StandardCharsets.UTF_8));
    }

    @Test(expected = Exception.class)
    public void rejectsV2BlobWithAlienKeyFingerprint() throws Exception {
        byte[] privateKey = Base64.getDecoder().decode(
            "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQglOUUktBwjCsYWYbHKE49MPcBRNwARR1ckvpxWd/ZUCqhRANCAAQTsaQgy0VGAzJnZm2JGjQKMROoBBKBmUzje/iPE5Nv/Zr9AfCcwhU7UewRFfPDiZi3E6ee9IJ69WzASCDs3vnG"
        );
        byte[] peerPublic = Base64.getDecoder().decode(
            "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEfWn8h7I2PKrU0VZQ1gJgeZ8k6g7M3/EqiMloJB47OqcZ21Z0JUOmKhIcTSgXl4KhJ2kKK+qCPLMRSse8pPzpkw=="
        );
        byte[] envelope = Base64.getDecoder().decode(
            "AAECAwQFBgcICQoLoLD/nEz0PbexcZeABjpe+KccGk3mC58/bsGjc+BoHK/ovn+rBoVlpsYlT2RMxk7IixI="
        );
        envelope[12] ^= 0x55; // подменный фингерпринт — блоб не «его пары»
        E2ECodec.decryptV2(E2ECodec.privateKey(privateKey), E2ECodec.publicKey(peerPublic), envelope);
    }
}

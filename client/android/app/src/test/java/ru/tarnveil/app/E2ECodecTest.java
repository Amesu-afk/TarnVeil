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
}

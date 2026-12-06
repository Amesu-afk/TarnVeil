package ru.tarnveil.app;

import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class E2ECodec {
    static final String PREFIX = "e2e:v1:";
    // Формат v2 (см. client/src/lib/crypto/e2ee.ts): "e2e:v2:" + base64(iv|fp|ct+tag),
    // fp = первые 4 байта SHA-256 от "tarnveil-dm-fp:v1|main|<base64(ECDH-секрета)>",
    // AAD = "tarnveil-dm:aad:v2|main|" + fp. Писатель везде пишет v2; v1
    // (encrypt ниже) остался только для чтения старых сообщений.
    static final String PREFIX_V2 = "e2e:v2:";
    private static final int IV_BYTES = 12;
    private static final int FP_BYTES = 4;
    private static final int TAG_BITS = 128;

    private E2ECodec() {}

    static PrivateKey privateKey(byte[] pkcs8) throws Exception {
        return KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
    }

    static PublicKey publicKey(byte[] spki) throws Exception {
        return KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(spki));
    }

    static byte[] decrypt(PrivateKey mine, PublicKey peer, byte[] envelope) throws Exception {
        if (envelope.length <= IV_BYTES) throw new IllegalArgumentException("Encrypted message is too short");
        byte[] iv = new byte[IV_BYTES];
        byte[] ciphertext = new byte[envelope.length - IV_BYTES];
        System.arraycopy(envelope, 0, iv, 0, IV_BYTES);
        System.arraycopy(envelope, IV_BYTES, ciphertext, 0, ciphertext.length);

        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, sharedKey(mine, peer), new GCMParameterSpec(TAG_BITS, iv));
        return cipher.doFinal(ciphertext);
    }

    static byte[] decryptV2(PrivateKey mine, PublicKey peer, byte[] envelope) throws Exception {
        if (envelope.length <= IV_BYTES + FP_BYTES) throw new IllegalArgumentException("Encrypted v2 message is too short");
        byte[] shared = ecdhSecret(mine, peer);
        byte[] iv = new byte[IV_BYTES];
        byte[] fp = new byte[FP_BYTES];
        byte[] ciphertext = new byte[envelope.length - IV_BYTES - FP_BYTES];
        System.arraycopy(envelope, 0, iv, 0, IV_BYTES);
        System.arraycopy(envelope, IV_BYTES, fp, 0, FP_BYTES);
        System.arraycopy(envelope, IV_BYTES + FP_BYTES, ciphertext, 0, ciphertext.length);

        // Фингерпринт обязан совпасть с выводимым из НАШЕГО общего секрета: это и есть
        // привязка «это сообщение зашифровано этой парой ключей» (аналог проверки AAD,
        // но по фингерпринту злой сервер не сможет подставить блоб под другой ключ).
        byte[] expected = keyFingerprint(shared);
        for (int i = 0; i < FP_BYTES; i++) {
            if (fp[i] != expected[i]) throw new IllegalArgumentException("Key fingerprint mismatch");
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        GCMParameterSpec spec = new GCMParameterSpec(TAG_BITS, iv);
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(shared, "AES"), spec);
        cipher.updateAAD(aadV2(fp));
        return cipher.doFinal(ciphertext);
    }

    static byte[] encryptV2(PrivateKey mine, PublicKey peer, String plaintext) throws Exception {
        byte[] shared = ecdhSecret(mine, peer);
        byte[] fp = keyFingerprint(shared);
        byte[] iv = new byte[IV_BYTES];
        new SecureRandom().nextBytes(iv);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(shared, "AES"), new GCMParameterSpec(TAG_BITS, iv));
        cipher.updateAAD(aadV2(fp));
        byte[] ciphertext = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        byte[] envelope = new byte[iv.length + fp.length + ciphertext.length];
        System.arraycopy(iv, 0, envelope, 0, iv.length);
        System.arraycopy(fp, 0, envelope, iv.length, fp.length);
        System.arraycopy(ciphertext, 0, envelope, iv.length + fp.length, ciphertext.length);
        return envelope;
    }

    private static byte[] aadV2(byte[] fp) {
        byte[] aadPrefix = "tarnveil-dm:aad:v2|main|".getBytes(StandardCharsets.UTF_8);
        byte[] aad = new byte[aadPrefix.length + fp.length];
        System.arraycopy(aadPrefix, 0, aad, 0, aadPrefix.length);
        System.arraycopy(fp, 0, aad, aadPrefix.length, fp.length);
        return aad;
    }

    static byte[] encrypt(PrivateKey mine, PublicKey peer, String plaintext) throws Exception {
        byte[] iv = new byte[IV_BYTES];
        new SecureRandom().nextBytes(iv);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, sharedKey(mine, peer), new GCMParameterSpec(TAG_BITS, iv));
        byte[] ciphertext = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
        byte[] envelope = new byte[iv.length + ciphertext.length];
        System.arraycopy(iv, 0, envelope, 0, iv.length);
        System.arraycopy(ciphertext, 0, envelope, iv.length, ciphertext.length);
        return envelope;
    }

    private static SecretKeySpec sharedKey(PrivateKey mine, PublicKey peer) throws Exception {
        return new SecretKeySpec(ecdhSecret(mine, peer), "AES");
    }

    private static byte[] ecdhSecret(PrivateKey mine, PublicKey peer) throws Exception {
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(mine);
        agreement.doPhase(peer, true);
        return agreement.generateSecret();
    }

    private static byte[] keyFingerprint(byte[] shared) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        // Собственный base64 (стандартный алфавит, с padding — как b64encode в e2ee.ts):
        // java.util.Base64 требует API 26 (minSdk 24), а android.util.Base64 не работает
        // в JVM-юнитах. Векторный тест (E2ECodecTest) сверяет совместимость с WebCrypto.
        byte[] hash = digest.digest(("tarnveil-dm-fp:v1|main|" + base64(shared)).getBytes(StandardCharsets.UTF_8));
        byte[] fp = new byte[FP_BYTES];
        System.arraycopy(hash, 0, fp, 0, FP_BYTES);
        return fp;
    }

    private static final char[] B64_ALPHABET =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray();

    static String base64(byte[] data) {
        StringBuilder out = new StringBuilder((data.length + 2) / 3 * 4);
        for (int i = 0; i < data.length; i += 3) {
            int b0 = data[i] & 0xff;
            int b1 = i + 1 < data.length ? data[i + 1] & 0xff : 0;
            int b2 = i + 2 < data.length ? data[i + 2] & 0xff : 0;
            out.append(B64_ALPHABET[b0 >>> 2]);
            out.append(B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)]);
            out.append(i + 1 < data.length ? B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >>> 6)] : '=');
            out.append(i + 2 < data.length ? B64_ALPHABET[b2 & 0x3f] : '=');
        }
        return out.toString();
    }
}

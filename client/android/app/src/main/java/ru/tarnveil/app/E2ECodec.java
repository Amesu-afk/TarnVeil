package ru.tarnveil.app;

import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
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
    private static final int IV_BYTES = 12;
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
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(mine);
        agreement.doPhase(peer, true);
        return new SecretKeySpec(agreement.generateSecret(), "AES");
    }
}

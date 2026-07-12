package com.voxgrid.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class SecureSessionStore {
    private static final String PREFS = "native_notification_session";
    private static final String KEY_ALIAS = "tarnveil_notification_wrap_v1";
    private static final String UID = "uid";
    private static final String TOKEN_IV = "token_iv";
    private static final String TOKEN_CT = "token_ct";
    private static final String PRIVATE_IV = "private_iv";
    private static final String PRIVATE_CT = "private_ct";

    private SecureSessionStore() {}

    static synchronized void setSession(Context context, String userId, String authToken, byte[] privateKeyPkcs8) throws Exception {
        SharedPreferences prefs = prefs(context);
        if (!userId.equals(prefs.getString(UID, ""))) prefs.edit().clear().putString(UID, userId).commit();
        putEncrypted(prefs, TOKEN_IV, TOKEN_CT, authToken.getBytes(StandardCharsets.UTF_8));
        if (privateKeyPkcs8 != null && privateKeyPkcs8.length > 0) {
            E2ECodec.privateKey(privateKeyPkcs8); // reject malformed key material before storing it
            putEncrypted(prefs, PRIVATE_IV, PRIVATE_CT, privateKeyPkcs8);
        }
    }

    static synchronized void clear(Context context) {
        prefs(context).edit().clear().apply();
    }

    static synchronized String authToken(Context context) throws Exception {
        byte[] value = getEncrypted(prefs(context), TOKEN_IV, TOKEN_CT);
        return value == null ? null : new String(value, StandardCharsets.UTF_8);
    }

    static synchronized java.security.PrivateKey privateKey(Context context) throws Exception {
        byte[] value = getEncrypted(prefs(context), PRIVATE_IV, PRIVATE_CT);
        return value == null ? null : E2ECodec.privateKey(value);
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static void putEncrypted(SharedPreferences prefs, String ivName, String ctName, byte[] plaintext) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, wrappingKey());
        byte[] ciphertext = cipher.doFinal(plaintext);
        prefs.edit()
            .putString(ivName, Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
            .putString(ctName, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            .commit();
    }

    private static byte[] getEncrypted(SharedPreferences prefs, String ivName, String ctName) throws Exception {
        String iv = prefs.getString(ivName, null);
        String ciphertext = prefs.getString(ctName, null);
        if (iv == null || ciphertext == null) return null;
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(
            Cipher.DECRYPT_MODE,
            wrappingKey(),
            new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP))
        );
        return cipher.doFinal(Base64.decode(ciphertext, Base64.NO_WRAP));
    }

    private static SecretKey wrappingKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (!keyStore.containsAlias(KEY_ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(
                new KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            );
            generator.generateKey();
        }
        return ((KeyStore.SecretKeyEntry) keyStore.getEntry(KEY_ALIAS, null)).getSecretKey();
    }
}

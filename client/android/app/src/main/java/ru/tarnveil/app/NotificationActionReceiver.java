package ru.tarnveil.app;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.util.Base64;
import androidx.core.app.RemoteInput;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

public class NotificationActionReceiver extends BroadcastReceiver {
    private static final String API = "https://tarnveil.ru";
    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool();

    @Override
    public void onReceive(Context context, Intent intent) {
        PendingResult pending = goAsync();
        EXECUTOR.execute(() -> {
            try {
                handle(context.getApplicationContext(), intent);
            } catch (Exception error) {
                int id = intent.getIntExtra(TarnVeilMessagingService.EXTRA_NOTIFICATION_ID, 0);
                TarnVeilMessagingService.showActionFailure(
                    context,
                    id,
                    "Не удалось выполнить действие — откройте приложение"
                );
            } finally {
                pending.finish();
            }
        });
    }

    private void handle(Context context, Intent intent) throws Exception {
        String token = SecureSessionStore.authToken(context);
        if (token == null || token.isEmpty()) throw new IllegalStateException("Native auth session is missing");
        String fromUserId = intent.getStringExtra(TarnVeilMessagingService.EXTRA_FROM_USER_ID);
        String rawThread = intent.getStringExtra(TarnVeilMessagingService.EXTRA_THREAD);
        boolean encrypted = intent.getBooleanExtra(TarnVeilMessagingService.EXTRA_ENCRYPTED, false);
        String thread = TarnVeilMessagingService.normalizeThread(rawThread);
        int notificationId = intent.getIntExtra(TarnVeilMessagingService.EXTRA_NOTIFICATION_ID, 0);
        if (fromUserId == null || fromUserId.isEmpty()) throw new IllegalArgumentException("Sender is missing");

        // Pending intents created by older builds do not identify the stream. An
        // encrypted action without that marker could belong to a secret chat, so
        // fail closed instead of replying to or clearing the wrong thread.
        if (!canAcceptInlineReply(rawThread, encrypted)) {
            throw new IllegalStateException("Notification thread is missing; open the chat to act safely");
        }

        if (TarnVeilMessagingService.ACTION_REPLY.equals(intent.getAction())) {
            if ("secret".equals(thread)) throw new IllegalStateException("Inline reply is not available for secret chats");
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            CharSequence input = results == null ? null : results.getCharSequence(TarnVeilMessagingService.REMOTE_INPUT_REPLY);
            String plaintext = input == null ? "" : input.toString().trim();
            if (plaintext.isEmpty()) return;
            String content = encryptReplyIfNeeded(context, intent, plaintext);
            JSONObject body = new JSONObject()
                .put("recipientId", fromUserId)
                .put("content", content)
                .put("thread", thread)
                .put("clientId", "native-" + UUID.randomUUID());
            post("/push/reply", body, token);
            try {
                markRead(fromUserId, thread, token);
            } catch (Exception ignored) {
                // The reply was already accepted; do not tell the user it failed
                // merely because the secondary read receipt could not be saved.
            }
        } else if (TarnVeilMessagingService.ACTION_READ.equals(intent.getAction())) {
            markRead(fromUserId, thread, token);
        } else {
            return;
        }

        context.getSystemService(NotificationManager.class).cancel(notificationId);
    }

    private String encryptReplyIfNeeded(Context context, Intent intent, String plaintext) throws Exception {
        if (!intent.getBooleanExtra(TarnVeilMessagingService.EXTRA_ENCRYPTED, false)) return plaintext;
        String peerKey = intent.getStringExtra(TarnVeilMessagingService.EXTRA_PEER_PUBLIC_KEY);
        PrivateKey mine = SecureSessionStore.privateKey(context);
        if (mine == null || peerKey == null || peerKey.isEmpty()) throw new IllegalStateException("E2EE key is missing");
        PublicKey peer = E2ECodec.publicKey(Base64.decode(peerKey, Base64.DEFAULT));
        return E2ECodec.PREFIX_V2 + Base64.encodeToString(E2ECodec.encryptV2(mine, peer, plaintext), Base64.NO_WRAP);
    }

    private void markRead(String fromUserId, String thread, String token) throws Exception {
        post("/read", new JSONObject().put("kind", readKind(thread)).put("refId", fromUserId), token);
    }

    static String readKind(String thread) {
        return "secret".equals(thread) ? "dm_secret" : "dm";
    }

    static boolean canAcceptInlineReply(String rawThread, boolean encrypted) {
        return !encrypted || rawThread != null;
    }

    private void post(String path, JSONObject body, String token) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(API + path).openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(10_000);
            connection.setReadTimeout(10_000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("Authorization", "Bearer " + token);
            byte[] encoded = body.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(encoded.length);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(encoded);
            }
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) throw new IllegalStateException("HTTP " + status + " for " + path);
        } finally {
            connection.disconnect();
        }
    }
}

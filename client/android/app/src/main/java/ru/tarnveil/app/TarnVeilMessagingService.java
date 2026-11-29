package ru.tarnveil.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.RemoteInput;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.nio.charset.StandardCharsets;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.util.Map;
import org.json.JSONObject;

public class TarnVeilMessagingService extends FirebaseMessagingService {
    static final String CHANNEL_MESSAGES = "messages_v2";
    static final String ACTION_REPLY = "ru.tarnveil.app.NOTIFICATION_REPLY";
    static final String ACTION_READ = "ru.tarnveil.app.NOTIFICATION_READ";
    static final String EXTRA_FROM_USER_ID = "from_user_id";
    static final String EXTRA_PEER_PUBLIC_KEY = "peer_public_key";
    static final String EXTRA_ENCRYPTED = "encrypted";
    static final String EXTRA_THREAD = "thread";
    static final String EXTRA_NOTIFICATION_ID = "notification_id";
    static final String REMOTE_INPUT_REPLY = "inline_reply";

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        Map<String, String> data = remoteMessage.getData();
        if ("dm".equals(data.get("type"))) {
            showDirectMessage(data);
            return;
        }
        PushNotificationsPlugin.sendRemoteMessage(remoteMessage);
    }

    @Override
    public void onNewToken(@NonNull String token) {
        PushNotificationsPlugin.onNewToken(token);
    }

    private void showDirectMessage(Map<String, String> data) {
        ensureMessageChannel(this);
        String fromUserId = value(data, "fromUserId");
        String title = fallback(value(data, "title"), "TarnVeil");
        boolean encrypted = "1".equals(data.get("encrypted"));
        String thread = threadOf(data);
        String peerPublicKey = value(data, "senderPubKey");
        String preview = preview(data, encrypted, peerPublicKey);
        int notificationId = notificationId(fromUserId);

        Intent openIntent = new Intent(this, MainActivity.class)
            .putExtra("notification_type", "dm")
            .putExtra(EXTRA_FROM_USER_ID, fromUserId)
            .putExtra(EXTRA_THREAD, thread)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPendingIntent = PendingIntent.getActivity(
            this,
            requestCode(notificationId, 1),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent readIntent = actionIntent(ACTION_READ, fromUserId, peerPublicKey, encrypted, thread, notificationId);
        PendingIntent readPendingIntent = PendingIntent.getBroadcast(
            this,
            requestCode(notificationId, 2),
            readIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Action readAction = new NotificationCompat.Action.Builder(
            android.R.drawable.ic_menu_view,
            "Прочитано",
            readPendingIntent
        ).build();

        NotificationCompat.Builder builder = baseBuilder(this, title, preview)
            .setContentIntent(openPendingIntent)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(preview));

        if (canReply(encrypted, peerPublicKey, thread)) {
            Intent replyIntent = actionIntent(ACTION_REPLY, fromUserId, peerPublicKey, encrypted, thread, notificationId);
            int replyFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) replyFlags |= PendingIntent.FLAG_MUTABLE;
            PendingIntent replyPendingIntent = PendingIntent.getBroadcast(
                this,
                requestCode(notificationId, 3),
                replyIntent,
                replyFlags
            );
            RemoteInput input = new RemoteInput.Builder(REMOTE_INPUT_REPLY).setLabel("Ответить").build();
            NotificationCompat.Action replyAction = new NotificationCompat.Action.Builder(
                android.R.drawable.ic_menu_send,
                "Ответить",
                replyPendingIntent
            )
                .addRemoteInput(input)
                .setAllowGeneratedReplies(true)
                .build();
            builder.addAction(replyAction);
        }
        builder.addAction(readAction);

        try {
            NotificationManagerCompat.from(this).notify(notificationId, builder.build());
        } catch (SecurityException ignored) {
            // Android 13+: permission may have been revoked after FCM registration.
        }
    }

    private Intent actionIntent(String action, String fromUserId, String peerPublicKey, boolean encrypted, String thread, int notificationId) {
        return new Intent(this, NotificationActionReceiver.class)
            .setAction(action)
            .putExtra(EXTRA_FROM_USER_ID, fromUserId)
            .putExtra(EXTRA_PEER_PUBLIC_KEY, peerPublicKey)
            .putExtra(EXTRA_ENCRYPTED, encrypted)
            .putExtra(EXTRA_THREAD, thread)
            .putExtra(EXTRA_NOTIFICATION_ID, notificationId);
    }

    static String threadOf(Map<String, String> data) {
        return normalizeThread(data.get("thread"));
    }

    static String normalizeThread(String thread) {
        return "secret".equals(thread) ? "secret" : "main";
    }

    static boolean supportsInlineReply(String thread) {
        return !"secret".equals(thread);
    }

    private String preview(Map<String, String> data, boolean encrypted, String peerPublicKey) {
        String content = value(data, "content");
        if (!encrypted) return fallback(content, fallback(value(data, "body"), "Новое сообщение"));
        if (content.isEmpty() || peerPublicKey.isEmpty()) return "🔒 Новое зашифрованное сообщение";
        try {
            PrivateKey mine = SecureSessionStore.privateKey(this);
            if (mine == null) return "🔒 Откройте TarnVeil для просмотра сообщения";
            PublicKey peer = E2ECodec.publicKey(Base64.decode(peerPublicKey, Base64.DEFAULT));
            byte[] plaintextBytes;
            if (content.startsWith(E2ECodec.PREFIX_V2)) {
                byte[] envelope = Base64.decode(content.substring(E2ECodec.PREFIX_V2.length()), Base64.DEFAULT);
                plaintextBytes = E2ECodec.decryptV2(mine, peer, envelope);
            } else {
                byte[] envelope = Base64.decode(content.substring(E2ECodec.PREFIX.length()), Base64.DEFAULT);
                plaintextBytes = E2ECodec.decrypt(mine, peer, envelope);
            }
            String plaintext = new String(plaintextBytes, StandardCharsets.UTF_8);
            try {
                JSONObject parsed = new JSONObject(plaintext);
                String text = parsed.optString("t", "");
                return text.isEmpty() ? "📎 Вложение" : text;
            } catch (Exception ignored) {
                return plaintext;
            }
        } catch (Exception ignored) {
            return "🔒 Не удалось расшифровать — откройте TarnVeil";
        }
    }

    private boolean canReply(boolean encrypted, String peerPublicKey, String thread) {
        if (!supportsInlineReply(thread)) return false;
        if (!encrypted) return true;
        if (peerPublicKey.isEmpty()) return false;
        try {
            return SecureSessionStore.privateKey(this) != null;
        } catch (Exception ignored) {
            return false;
        }
    }

    static NotificationCompat.Builder baseBuilder(Context context, String title, String body) {
        return new NotificationCompat.Builder(context, CHANNEL_MESSAGES)
            .setSmallIcon(context.getApplicationInfo().icon)
            .setContentTitle(title)
            .setContentText(body)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true);
    }

    static void showActionFailure(Context context, int notificationId, String message) {
        ensureMessageChannel(context);
        try {
            NotificationManagerCompat.from(context).notify(
                notificationId,
                baseBuilder(context, "TarnVeil", message).setOnlyAlertOnce(true).build()
            );
        } catch (SecurityException ignored) {}
    }

    static void ensureMessageChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager.getNotificationChannel(CHANNEL_MESSAGES) != null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_MESSAGES,
            "Сообщения",
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
    }

    static int notificationId(String fromUserId) {
        return 0x40000000 | (fromUserId.hashCode() & 0x3fffffff);
    }

    private static int requestCode(int notificationId, int action) {
        return notificationId ^ (action * 0x45d9f3b);
    }

    private static String value(Map<String, String> data, String key) {
        String value = data.get(key);
        return value == null ? "" : value;
    }

    private static String fallback(String value, String fallback) {
        return value == null || value.isEmpty() ? fallback : value;
    }
}

package ru.tarnveil.app;

import android.content.Intent;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NotificationBridge")
public class NotificationBridgePlugin extends Plugin {

    @PluginMethod
    public void setSession(PluginCall call) {
        String userId = call.getString("userId", "").trim();
        String authToken = call.getString("authToken", "").trim();
        String privateKey = call.getString("privateKeyPkcs8");
        if (userId.isEmpty() || authToken.isEmpty()) {
            call.reject("userId and authToken are required");
            return;
        }
        try {
            byte[] keyBytes = privateKey == null || privateKey.isEmpty()
                ? null
                : Base64.decode(privateKey, Base64.DEFAULT);
            SecureSessionStore.setSession(getContext(), userId, authToken, keyBytes);
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not protect Android notification session", error);
        }
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        SecureSessionStore.clear(getContext());
        call.resolve();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        String type = intent.getStringExtra("notification_type");
        if (type == null) return;
        JSObject data = new JSObject();
        data.put("type", type);
        data.put("fromUserId", intent.getStringExtra("from_user_id"));
        data.put("thread", TarnVeilMessagingService.normalizeThread(intent.getStringExtra(TarnVeilMessagingService.EXTRA_THREAD)));
        notifyListeners("notificationAction", data, true);
        intent.removeExtra("notification_type");
        intent.removeExtra("from_user_id");
        intent.removeExtra(TarnVeilMessagingService.EXTRA_THREAD);
    }
}

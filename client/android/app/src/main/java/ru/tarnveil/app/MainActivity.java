package ru.tarnveil.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // This must run before BridgeActivity constructs Capacitor's MessageHandler.
        // Otherwise an old WebView silently exposes the addJavascriptInterface fallback.
        if (!WebViewSecurityPolicy.isSecureBridgeAvailable(this)) {
            throw new IllegalStateException(
                "A supported Android System WebView with WEB_MESSAGE_LISTENER is required"
            );
        }
        registerPlugin(NotificationBridgePlugin.class);
        UpdateSupport.register(this); // AppUpdate — только во флейворе direct
        registerPlugin(CallAudioPlugin.class);
        super.onCreate(savedInstanceState);
    }
}

package ru.tarnveil.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NotificationBridgePlugin.class);
        UpdateSupport.register(this); // AppUpdate — только во флейворе direct
        registerPlugin(CallAudioPlugin.class);
        super.onCreate(savedInstanceState);
    }
}

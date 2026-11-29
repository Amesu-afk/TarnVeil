package ru.tarnveil.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class WebViewSecurityPolicyTest {
    @Test
    public void chromiumVersionsBelowTheSecureBridgeFloorAreRejected() {
        assertFalse(WebViewSecurityPolicy.meetsMinimumVersion("com.android.webview", "99.9.4843.88"));
        assertFalse(WebViewSecurityPolicy.meetsMinimumVersion("com.google.android.webview", "60.0.3112.116"));
        assertFalse(WebViewSecurityPolicy.meetsMinimumVersion("com.android.webview", null));
        assertFalse(WebViewSecurityPolicy.meetsMinimumVersion("com.android.webview", "unknown"));
    }

    @Test
    public void chromiumVersionsAtOrAboveTheFloorUseTheModernBridge() {
        assertTrue(WebViewSecurityPolicy.meetsMinimumVersion("com.android.webview", "100.0.4896.58"));
        assertTrue(WebViewSecurityPolicy.meetsMinimumVersion("com.google.android.webview", "141.0.7390.0"));
    }

    @Test
    public void huaweiUsesItsSeparateVersionSchemeAndStillNeedsTheFeatureCheck() {
        assertFalse(WebViewSecurityPolicy.meetsMinimumVersion("com.huawei.webview", "9.9.0"));
        assertTrue(WebViewSecurityPolicy.meetsMinimumVersion("com.huawei.webview", "10.0.0"));
    }
}

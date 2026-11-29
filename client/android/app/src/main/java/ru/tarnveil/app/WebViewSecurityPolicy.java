package ru.tarnveil.app;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.WebView;
import androidx.webkit.WebViewFeature;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Security gate for Capacitor's origin-scoped WebView bridge. */
public final class WebViewSecurityPolicy {
    public static final int MINIMUM_WEBVIEW_MAJOR_VERSION = 100;
    public static final int MINIMUM_HUAWEI_WEBVIEW_MAJOR_VERSION = 10;

    private static final String HUAWEI_WEBVIEW = "com.huawei.webview";
    private static final Pattern MAJOR_VERSION = Pattern.compile("(\\d+)");
    private static final String[] LEGACY_WEBVIEW_PACKAGES = {
        "com.android.chrome",
        "com.google.android.webview",
        "com.android.webview",
        "com.amazon.webview.chromium",
        HUAWEI_WEBVIEW
    };

    private WebViewSecurityPolicy() {}

    /**
     * Capacitor uses addJavascriptInterface when WEB_MESSAGE_LISTENER is absent.
     * Never construct its bridge in that state: the legacy interface is exposed
     * to every frame instead of being restricted to trusted main-frame origins.
     */
    public static boolean isSecureBridgeAvailable(android.content.Context context) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return false;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PackageInfo current = WebView.getCurrentWebViewPackage();
            return current != null && meetsMinimumVersion(current.packageName, current.versionName);
        }

        PackageManager packageManager = context.getPackageManager();
        for (String packageName : LEGACY_WEBVIEW_PACKAGES) {
            try {
                PackageInfo info = packageManager.getPackageInfo(packageName, 0);
                if (meetsMinimumVersion(packageName, info.versionName)) return true;
            } catch (PackageManager.NameNotFoundException ignored) {
                // Try the next provider, matching Capacitor's pre-O detection.
            }
        }
        return false;
    }

    /** Pure version policy, kept separate so both Android flavors can unit-test it. */
    public static boolean meetsMinimumVersion(String packageName, String versionName) {
        if (versionName == null) return false;
        Matcher matcher = MAJOR_VERSION.matcher(versionName);
        if (!matcher.find()) return false;
        try {
            int major = Integer.parseInt(matcher.group(1));
            int minimum = HUAWEI_WEBVIEW.equals(packageName)
                ? MINIMUM_HUAWEI_WEBVIEW_MAJOR_VERSION
                : MINIMUM_WEBVIEW_MAJOR_VERSION;
            return major >= minimum;
        } catch (NumberFormatException error) {
            return false;
        }
    }
}

package ru.tarnveil.app;

import java.io.IOException;
import java.net.URL;

final class UpdateSource {
    private UpdateSource() {}

    static URL manifestUrl() throws IOException {
        return new URL("https://" + BuildConfig.UPDATE_RELEASE_HOST + "/" + BuildConfig.UPDATE_REPOSITORY
            + "/releases/latest/download/android-release.json");
    }

    static boolean isTrusted(URL url, boolean redirect) {
        if (!"https".equalsIgnoreCase(url.getProtocol()) || url.getUserInfo() != null
            || url.getRef() != null || (url.getPort() != -1 && url.getPort() != 443)) return false;
        if (BuildConfig.UPDATE_LEGACY_HOST.equalsIgnoreCase(url.getHost())) return true;
        if (BuildConfig.UPDATE_RELEASE_HOST.equalsIgnoreCase(url.getHost()) && url.getQuery() == null) {
            String prefix = "/" + BuildConfig.UPDATE_REPOSITORY + "/releases/";
            if (!url.getPath().startsWith(prefix)) return false;
            return url.getPath().substring(prefix.length()).matches(
                "(?:latest/download|download/v[0-9]+\\.[0-9]+\\.[0-9]+)/(?:android-release\\.json|tarnveil\\.apk)"
            );
        }
        return redirect && BuildConfig.UPDATE_ASSET_HOST.equalsIgnoreCase(url.getHost())
            && url.getPath().matches("/github-production-release-asset/" + BuildConfig.UPDATE_REPOSITORY_ID + "/[a-f0-9-]+");
    }
}

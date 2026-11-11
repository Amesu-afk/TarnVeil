package ru.tarnveil.app;

import static org.junit.Assert.*;
import java.net.URL;
import org.junit.Test;

public class UpdateSourceTest {
    @Test public void trustsReleaseRepositoryAndItsAssetRedirects() throws Exception {
        assertEquals("https://github.com/Amesu-afk/TarnVeil/releases/latest/download/android-release.json", UpdateSource.manifestUrl().toString());
        assertTrue(UpdateSource.isTrusted(new URL("https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk"), false));
        URL cdn = new URL("https://release-assets.githubusercontent.com/github-production-release-asset/1280308208/abcd-1234?token=temporary");
        assertFalse(UpdateSource.isTrusted(cdn, false));
        assertTrue(UpdateSource.isTrusted(cdn, true));
        assertTrue(UpdateSource.isTrusted(new URL("https://tarnveil.ru/download/tarnveil.apk"), false));
    }

    @Test public void rejectsWrongRepositoryAndInsecureRedirects() throws Exception {
        String[] bad = {
            "http://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk",
            "https://github.com/other/TarnVeil/releases/download/v4.0.2/tarnveil.apk",
            "https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/evil.apk",
            "https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk?other=true",
            "https://github.com:444/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk",
            "https://user:password@tarnveil.ru/download/tarnveil.apk",
            "https://release-assets.githubusercontent.com/github-production-release-asset/123/abcd-1234",
            "https://release-assets.githubusercontent.com.evil.test/github-production-release-asset/1280308208/abcd-1234"
        };
        for (String url : bad) assertFalse(url, UpdateSource.isTrusted(new URL(url), true));
    }
}

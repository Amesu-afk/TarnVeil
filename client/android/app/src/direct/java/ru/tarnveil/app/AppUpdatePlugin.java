package ru.tarnveil.app;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean(false);
    private File downloadedApk;

    @PluginMethod
    public void getReleaseManifest(PluginCall call) {
        executor.execute(() -> {
            HttpURLConnection connection = null;
            try {
                connection = openUpdateConnection(UpdateSource.manifestUrl(), "application/json", true);
                if (connection.getContentLengthLong() > 1024 * 1024) throw new IOException("Манифест обновления слишком большой");
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                try (BufferedInputStream input = new BufferedInputStream(connection.getInputStream())) {
                    byte[] buffer = new byte[8192];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        if (output.size() + count > 1024 * 1024) throw new IOException("Манифест обновления слишком большой");
                        output.write(buffer, 0, count);
                    }
                }
                JSObject result = new JSObject();
                result.put("manifest", new JSObject(new String(output.toByteArray(), StandardCharsets.UTF_8)));
                getBridge().executeOnMainThread(() -> call.resolve(result));
            } catch (Exception error) {
                getBridge().executeOnMainThread(() -> call.reject("Не удалось проверить обновления: " + error.getMessage()));
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String expectedSha256 = call.getString("sha256", "").trim().toLowerCase(Locale.ROOT);
        URL url;
        try {
            url = new URL(rawUrl);
        } catch (Exception error) {
            call.reject("Некорректная ссылка на обновление");
            return;
        }
        if (!UpdateSource.isTrusted(url, false) || !url.getPath().endsWith(".apk")) {
            call.reject("Недопустимый источник обновления TarnVeil");
            return;
        }
        if (!expectedSha256.matches("[0-9a-f]{64}")) {
            call.reject("В манифесте обновления отсутствует корректный SHA-256");
            return;
        }
        if (!busy.compareAndSet(false, true)) {
            call.reject("Обновление уже загружается");
            return;
        }

        executor.execute(() -> download(call, url, expectedSha256));
    }

    private HttpURLConnection openUpdateConnection(URL url, String accept, boolean metadata) throws IOException {
        URL current = url;
        for (int redirects = 0; ; redirects++) {
            if (!UpdateSource.isTrusted(current, redirects > 0)) throw new IOException("Недопустимое перенаправление обновления");
            HttpURLConnection connection = (HttpURLConnection) current.openConnection();
            connection.setConnectTimeout(metadata ? 10_000 : 20_000);
            connection.setReadTimeout(metadata ? 15_000 : 45_000);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestProperty("Cache-Control", "no-cache");
            connection.setRequestProperty("Accept", accept);
            connection.setRequestProperty("User-Agent", "TarnVeil-Android-Updater");
            int status;
            try { status = connection.getResponseCode(); }
            catch (IOException error) { connection.disconnect(); throw error; }
            if (status >= 300 && status < 400) {
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                if (location == null || redirects >= 4) throw new IOException("Недопустимое перенаправление обновления");
                current = new URL(current, location);
                continue;
            }
            if (status != 200) { connection.disconnect(); throw new IOException("Сервер вернул ошибку " + status); }
            return connection;
        }
    }

    private void download(PluginCall call, URL url, String expectedSha256) {
        HttpURLConnection connection = null;
        File partial = null;
        try {
            File updateDir = new File(getContext().getCacheDir(), "updates");
            if (!updateDir.exists() && !updateDir.mkdirs()) throw new IOException("Не удалось создать папку загрузки");

            partial = new File(updateDir, "tarnveil-update.apk.part");
            downloadedApk = new File(updateDir, "tarnveil-update.apk");
            if (partial.exists() && !partial.delete()) throw new IOException("Не удалось очистить временный файл");
            if (downloadedApk.exists() && !downloadedApk.delete()) throw new IOException("Не удалось заменить старое обновление");

            connection = openUpdateConnection(url, "application/vnd.android.package-archive", false);

            long total = connection.getContentLengthLong();
            long downloaded = 0;
            int lastPercent = -1;
            byte[] buffer = new byte[64 * 1024];
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (
                BufferedInputStream input = new BufferedInputStream(connection.getInputStream());
                FileOutputStream output = new FileOutputStream(partial)
            ) {
                int count;
                while ((count = input.read(buffer)) != -1) {
                    output.write(buffer, 0, count);
                    digest.update(buffer, 0, count);
                    downloaded += count;
                    int percent = total > 0 ? (int) Math.min(99, downloaded * 100 / total) : 0;
                    if (percent != lastPercent) {
                        emitProgress(percent, downloaded, total);
                        lastPercent = percent;
                    }
                }
                output.getFD().sync();
            }
            if (downloaded <= 0) throw new IOException("Сервер вернул пустой файл");
            if (!MessageDigest.isEqual(digest.digest(), hexToBytes(expectedSha256))) {
                throw new IOException("Контрольная сумма APK не совпала — обновление отменено");
            }
            if (!partial.renameTo(downloadedApk)) throw new IOException("Не удалось подготовить APK к установке");
            verifyUpdateIdentity(downloadedApk);

            emitProgress(100, downloaded, total > 0 ? total : downloaded);
            getBridge().executeOnMainThread(() -> requestInstall(call));
        } catch (Exception error) {
            if (partial != null && partial.exists()) partial.delete();
            if (downloadedApk != null && downloadedApk.exists()) downloadedApk.delete();
            rejectOnMainThread(call, error.getMessage() == null ? "Не удалось загрузить обновление" : error.getMessage());
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    @SuppressWarnings("deprecation")
    private void verifyUpdateIdentity(File apk) throws IOException {
        try {
            PackageManager manager = getContext().getPackageManager();
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo installed = manager.getPackageInfo(getContext().getPackageName(), flags);
            PackageInfo candidate = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
            if (candidate == null || !getContext().getPackageName().equals(candidate.packageName)) {
                throw new IOException("APK предназначен для другого приложения");
            }
            long oldVersion = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? installed.getLongVersionCode() : installed.versionCode;
            long newVersion = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? candidate.getLongVersionCode() : candidate.versionCode;
            if (newVersion <= oldVersion) throw new IOException("Версия APK не новее установленной");
            Signature[] oldSigners = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? installed.signingInfo.getApkContentsSigners() : installed.signatures;
            Signature[] newSigners = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? candidate.signingInfo.getApkContentsSigners() : candidate.signatures;
            if (oldSigners == null || newSigners == null || oldSigners.length == 0
                || !new HashSet<>(Arrays.asList(oldSigners)).equals(new HashSet<>(Arrays.asList(newSigners)))) {
                throw new IOException("Подпись APK отличается от установленного TarnVeil");
            }
        } catch (PackageManager.NameNotFoundException | NullPointerException error) {
            throw new IOException("Не удалось проверить подпись APK", error);
        }
    }

    private static byte[] hexToBytes(String hex) {
        byte[] result = new byte[hex.length() / 2];
        for (int i = 0; i < result.length; i++) {
            int offset = i * 2;
            result[i] = (byte) Integer.parseInt(hex.substring(offset, offset + 2), 16);
        }
        return result;
    }

    private void emitProgress(int percent, long downloaded, long total) {
        JSObject data = new JSObject();
        data.put("percent", percent);
        data.put("bytesDownloaded", downloaded);
        data.put("totalBytes", Math.max(0, total));
        getBridge().executeOnMainThread(() -> notifyListeners("downloadProgress", data));
    }

    private void requestInstall(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent permissionIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            startActivityForResult(call, permissionIntent, "installPermissionResult");
            return;
        }
        launchInstaller(call);
    }

    @ActivityCallback
    private void installPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            busy.set(false);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            busy.set(false);
            call.reject("Разрешите установку приложений из TarnVeil и повторите обновление");
            return;
        }
        launchInstaller(call);
    }

    private void launchInstaller(PluginCall call) {
        if (downloadedApk == null || !downloadedApk.exists()) {
            busy.set(false);
            call.reject("Загруженный APK не найден");
            return;
        }
        try {
            Uri apkUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                downloadedApk
            );
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(apkUri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(install);
            busy.set(false);
            call.resolve();
        } catch (Exception error) {
            busy.set(false);
            call.reject(error.getMessage() == null ? "Не удалось открыть установку Android" : error.getMessage());
        }
    }

    private void rejectOnMainThread(PluginCall call, String message) {
        getBridge().executeOnMainThread(() -> {
            busy.set(false);
            call.reject(message);
        });
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}

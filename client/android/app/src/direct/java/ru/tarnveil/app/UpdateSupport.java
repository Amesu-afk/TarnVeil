package ru.tarnveil.app;

import com.getcapacitor.BridgeActivity;

/**
 * Флейвор `direct` — APK раздаётся с tarnveil.ru и обновляет себя сам.
 * Парная реализация для `store` ничего не регистрирует: в каталожной сборке
 * ни плагина, ни права REQUEST_INSTALL_PACKAGES нет вовсе (см. build.gradle).
 */
final class UpdateSupport {
    private UpdateSupport() {}

    static void register(BridgeActivity activity) {
        activity.registerPlugin(AppUpdatePlugin.class);
    }
}

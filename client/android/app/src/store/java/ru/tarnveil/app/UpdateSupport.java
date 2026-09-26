package ru.tarnveil.app;

import com.getcapacitor.BridgeActivity;

/**
 * Флейвор `store` — приложение обновляет каталог (Uptodown и подобные).
 * Самообновления здесь нет намеренно: AppUpdatePlugin в этот исходный набор
 * не входит, поэтому в APK не попадает даже его байткод, а вместе с ним —
 * и вызовы установщика пакетов, на которые реагируют антивирусные движки.
 *
 * Веб-часть видит отсутствие плагина через Capacitor.isPluginAvailable
 * и прячет кнопку «Проверить обновления» (см. AndroidUpdatePrompt.tsx).
 */
final class UpdateSupport {
    private UpdateSupport() {}

    static void register(BridgeActivity activity) {
        // Намеренно пусто.
    }
}

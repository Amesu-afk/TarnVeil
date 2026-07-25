# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ===== TarnVeil: правила под minifyEnabled true =====
# R8 ужимает и переименовывает Java-код. Всё, что находится по ИМЕНИ (из манифеста,
# рефлексией Capacitor или мостом WebView), переименовывать нельзя — иначе сборка
# компилируется, но падает уже на устройстве. JS-бандл в assets R8 не трогает вовсе.

# Наши классы: сервисы и ресиверы объявлены в AndroidManifest по имени, плагины
# Capacitor регистрируются рефлексией из MainActivity.
-keep class ru.tarnveil.app.** { *; }

# Плагины Capacitor и их методы: движок ищет их по аннотациям во время выполнения.
-keep public class * extends com.getcapacitor.Plugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod public <methods>;
}
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class org.apache.cordova.** { *; }

# Мост «JS → Java»: методы вызываются по имени из WebView.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Аннотации и сигнатуры нужны самим Capacitor/Firebase для рефлексии и generic-типов.
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod

# Читаемые стек-трейсы в отчётах об ошибках при сохранённой обфускации имён.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

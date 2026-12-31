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

# Rust and the Android WebView call these MainActivity methods by exact names
# (JNI strings / @JavascriptInterface). R8 cannot see those native edges, so
# release minification must keep the members and their runtime annotations.
# A method missing here works in `tauri android dev` (unminified) and fails
# only in release builds; src/android_jni_keep_tests.rs checks that every
# MainActivity method Rust names is listed.
-keepattributes RuntimeVisibleAnnotations
-keepclassmembers class com.readaware.app.MainActivity {
    java.lang.String installUpdateApk(java.lang.String);
    long installedVersionCode();
    public void sendToBackground();
    public int reminderAlarmPermission();
    public int requestReminderAlarmPermission();
    public java.lang.String replaceReminderAlarms(java.lang.String);
    public java.lang.String replaceReadingNotifications(java.lang.String);
    public void setStatusBarHidden(boolean);
    public void setSystemBarsDark(boolean);
    public void syncSafeArea();
    public void setVolumeKeyCapture(boolean);
    public void startBookPick(int);
    public java.lang.String takeBookPickResult();
    public java.lang.String describeDocument(java.lang.String);
    public void startFontPick(int);
    public java.lang.String takeFontPickResult();
    public void startFolderPick(int);
    public java.lang.String takeFolderPickResult();
    public void startExportFolderPick(int);
    public java.lang.String takeExportFolderPickResult();
    public java.lang.String createExportDocument(java.lang.String, java.lang.String, java.lang.String);
    public boolean deleteExportDocument(java.lang.String);
    public void startPluginFolderPick(int);
    public java.lang.String takePluginFolderPick();
    public void pluginFolderGiveUp(java.lang.String);
    public void pluginFolderCheck(java.lang.String);
    public java.lang.String pluginFolderEntries(java.lang.String, java.lang.String);
    public int pluginFolderOpen(java.lang.String, java.lang.String);
    public int pluginFolderOverwrite(java.lang.String, java.lang.String);
    public int pluginFolderCreate(java.lang.String, java.lang.String);
    public void pluginFolderRemove(java.lang.String, java.lang.String);
    public int batteryLevelPercent();
    public boolean batteryCharging();
    public java.lang.String textProcessors();
    public java.lang.String processText(java.lang.String, java.lang.String, java.lang.String);
    public java.lang.String shareText(java.lang.String);
}

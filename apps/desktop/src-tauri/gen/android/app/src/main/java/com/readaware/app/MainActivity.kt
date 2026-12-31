package com.readaware.app

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Base64
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.graphics.drawable.toBitmap
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File

class MainActivity : TauriActivity() {
  companion object {
    /** Classic requestCode for the book picker — distinct from the
     *  ActivityResult launchers Tauri's PluginManager registers. */
    private const val BOOK_PICK_REQUEST = 51733
    /** The folder (SAF tree) picker for folder imports. */
    private const val FOLDER_PICK_REQUEST = 51734
    /** The font-file picker (custom reading fonts). */
    private const val FONT_PICK_REQUEST = 51735
    private const val RESOURCE_PICK_REQUEST = 51736
    /** The folder (SAF tree) picker for bulk book exports. */
    private const val EXPORT_FOLDER_PICK_REQUEST = 51737
    /** The folder picker for a plugin's folder ([PluginFolders]). */
    private const val PLUGIN_FOLDER_PICK_REQUEST = 51738
    /** Mirrors `MAX_FOLDER_BOOKS` / `MAX_FOLDER_DEPTH` in book_folders.rs. */
    private const val FOLDER_PICK_MAX_BOOKS = 50000
    private const val FOLDER_PICK_MAX_DEPTH = 32
    /** Importable suffixes — mirror `is_book_path` in external_open.rs (the
     *  real book formats, not the picker's broader ZIP candidates). */
    private val FOLDER_BOOK_SUFFIXES = listOf(
      ".epub", ".mobi", ".prc", ".azw3", ".azw", ".kf8", ".fb2", ".fb2.zip", ".fbz",
      ".cbz", ".cbr", ".cb7", ".cbt", ".txt", ".text", ".html", ".htm", ".xhtml", ".pdf",
      ".md", ".markdown", ".docx", ".odt", ".rtf",
    )
  }

  @Volatile private var resourcePickGeneration = 0
  @Volatile private var resourcePickResult: String? = null

  /** Generation of the pick currently in flight; 0 = none. */
  @Volatile private var bookPickGeneration = 0

  /** Parked pick result: "<generation>" alone = cancelled, else
   *  "<generation>\n<uri>\t<displayName>\t<size>\n…" — name/size resolved
   *  from the content provider here, where the grant is certain, so the
   *  webview never has to query SAF. The webview collects it by POLLING
   *  (`book_pick_poll` over ordinary request/response IPC) instead of
   *  receiving a push: Tauri's own dialog plugin delivers activity results
   *  through a single mutable callback slot whose response can be dropped
   *  while the webview is paused mid round-trip — a cancel is lost nearly
   *  every time, a successful pick intermittently. Parked state + polling
   *  cannot lose the result. */
  @Volatile private var bookPickResult: String? = null
  /** While true, volume keys navigate the reader (page turns, or text-unit
   *  steps) instead of changing the volume. Toggled from Rust
   *  (`set_volume_key_capture`) while the web layer holds a claim on the keys,
   *  so media volume works normally otherwise. */
  @Volatile private var volumeKeysCaptured = false
  /** Generation of the font pick currently in flight; 0 = none. */
  @Volatile private var fontPickGeneration = 0
  /** Parked font-pick result in [bookPickResult]'s wire shape — collected by
   *  polling (`font_pick_poll`) for exactly the same reliability reason. */
  @Volatile private var fontPickResult: String? = null
  /** Generation of the folder pick in flight; 0 = none. */
  @Volatile private var folderPickGeneration = 0
  /** Parked folder-pick outcome as JSON (see book_folders.rs), collected by
   *  polling for the same reason as [bookPickResult]. Null while the picker
   *  is open or the walk is still running. */
  @Volatile private var folderPickResult: String? = null
  /** Generation of the export-folder pick in flight; 0 = none. */
  @Volatile private var exportFolderPickGeneration = 0
  /** Parked export-folder pick as JSON (see library_export.rs), collected by
   *  polling for the same reason as [bookPickResult]. */
  @Volatile private var exportFolderPickResult: String? = null
  /** APK waiting for the user to grant this app install-source permission. */
  @Volatile private var pendingUpdateApkPath: String? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // The shell reads the documents to open from the intent the activity is
    // created with. A task brought back from Recents, or rebuilt by the system,
    // comes with the intent it was first started with: that book was opened
    // then, and the permission to read it is gone.
    if (savedInstanceState != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) {
      intent = Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN)
    }
    super.onCreate(savedInstanceState)
    // A force stop clears the app's alarms and tells nobody: re-arm the
    // reminders' and reading notifications' stored plans (Rust replaces them
    // whenever they change).
    ReminderAlarms.restore(applicationContext)
    ReadingNotifications.restore(applicationContext)
    // The app draws edge-to-edge, but Android's WebView never surfaces the
    // system-bar/cutout insets through CSS `env(safe-area-inset-*)` the way
    // iOS does — so the web layer's `--ra-safe-*` variables resolve to 0 and
    // fixed chrome (the reader header, most visibly) lays out under the
    // status bar, where its buttons can never receive touches. Bridge the
    // real insets into those variables instead. Attached to the content view
    // (not the decor view) so the window's own insets handling is untouched.
    ViewCompat.setOnApplyWindowInsetsListener(
      findViewById<View>(android.R.id.content)
    ) { view, insets ->
      // Keyboard avoidance: edge-to-edge opts the window out of adjustResize,
      // so the IME just overlays the webview and bottom-anchored inputs (the
      // chat composer, search fields) end up behind it — the webview never
      // learns the keyboard exists. Shrink it ourselves: pad the content view
      // by the IME inset so the app-shell layout reflows above the keyboard.
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(0, 0, 0, ime.bottom)
      applySafeAreaToWebView(insets)
      insets
    }
    // Hand the back button/gesture to the web layer, which unwinds its own
    // navigation one layer at a time (dialogs → reader → shelf surfaces) and
    // calls `move_task_to_back` at the root. The default would finish() the
    // activity — tearing down the whole Tauri process, so every return to the
    // app became a cold start. (TauriActivity opts out of wry's own handler
    // via handleBackNavigation = false; the SPA has no WebView history anyway.)
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          // Keep the event name in step with platform/back-navigation.ts.
          findWebView(findViewById(android.R.id.content))?.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('ra-back-request', { cancelable: true }));",
            null,
          )
        }
      },
    )
    installBookPickBridge()
  }

  /**
   * The app window is never zoomable. The stock WebView only pinch-zooms
   * with built-in zoom controls on, yet the whole app zoomed on users'
   * devices, so state the settings rather than inherit the device's defaults.
   * The viewport meta in index.html fixes the scale on the web side as well,
   * and fixed-layout books zoom through their own pinch handling.
   */
  override fun onWebViewCreate(webView: WebView) {
    webView.settings.apply {
      setSupportZoom(false)
      builtInZoomControls = false
      displayZoomControls = false
    }
  }

  /** Called from Rust (the `move_task_to_back` command): background the app
   *  like Home does, keeping the process (and the loaded book) warm. */
  fun sendToBackground() {
    runOnUiThread { moveTaskToBack(true) }
  }

  /**
   * Show/hide the system status bar. Called from Rust (the
   * `set_status_bar_hidden` command) while the reader is open, for an
   * immersive reading surface. A swipe from the top edge reveals the bar
   * transiently while hidden.
   */
  fun setStatusBarHidden(hidden: Boolean) {
    runOnUiThread {
      val controller = WindowCompat.getInsetsController(window, window.decorView)
      if (hidden) {
        controller.systemBarsBehavior =
          WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.statusBars())
      } else {
        controller.show(WindowInsetsCompat.Type.statusBars())
      }
    }
  }

  /**
   * Draw the system bars' icons and buttons for a dark or a light page under
   * them. Called from Rust (the `set_system_bars_dark` command) whenever that
   * page changes: the window is edge-to-edge, so the app's own theme shows
   * behind the bars, while `enableEdgeToEdge()` in onCreate can only go by the
   * system's. The scrims are androidx's defaults; three-button navigation
   * draws one behind its buttons.
   */
  fun setSystemBarsDark(dark: Boolean) {
    runOnUiThread {
      enableEdgeToEdge(
        statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT) { dark },
        navigationBarStyle =
          SystemBarStyle.auto(
            Color.argb(0xe6, 0xFF, 0xFF, 0xFF),
            Color.argb(0x80, 0x1b, 0x1b, 0x1b),
          ) { dark },
      )
    }
  }

  /**
   * Re-dispatch the current window insets. Called from Rust (the
   * `sync_safe_area` command) once the web app has booted: a freshly loaded
   * document starts back at the CSS defaults (0), and the insets listener
   * above only fires again when the insets themselves change.
   */
  fun syncSafeArea() {
    runOnUiThread { findViewById<View>(android.R.id.content).requestApplyInsets() }
  }

  /** Called from Rust (the `set_volume_key_capture` command). */
  fun setVolumeKeyCapture(captured: Boolean) {
    volumeKeysCaptured = captured
  }

  /**
   * Battery percentage 0–100, or -1 when the system can't report it. Called
   * from Rust (the `battery_status` command) for the reader's header/footer
   * strips — `BatteryManager` queries need no permission and no UI thread.
   */
  fun batteryLevelPercent(): Int {
    val manager = getSystemService(BatteryManager::class.java) ?: return -1
    val level = manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
    return if (level in 0..100) level else -1
  }

  /** Whether the battery is currently charging (or full on a charger). */
  fun batteryCharging(): Boolean {
    val manager = getSystemService(BatteryManager::class.java) ?: return false
    return manager.isCharging
  }

  /**
   * Reminders (`reminders_mobile.rs`): the exact-alarm permission as an
   * `AlarmAccess` code, the system screen that grants it, and the plan every
   * reminder is replaced with. Called from Rust's pool, never the UI thread.
   */
  fun reminderAlarmPermission(): Int = ReminderAlarms.permission(applicationContext)

  fun requestReminderAlarmPermission(): Int = ReminderAlarms.requestPermission(this)

  fun replaceReminderAlarms(plan: String): String = ReminderAlarms.replace(applicationContext, plan)

  /** Reading notifications (`reminders_mobile.rs`): the plan they are
   * replaced with. Called from Rust's pool, never the UI thread. */
  fun replaceReadingNotifications(plan: String): String = ReadingNotifications.replace(applicationContext, plan)

  /** Current Android build number, used to reject non-upgrade release APKs. */
  fun installedVersionCode(): Long {
    @Suppress("DEPRECATION")
    val packageInfo = packageManager.getPackageInfo(packageName, 0)
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      packageInfo.longVersionCode
    } else {
      @Suppress("DEPRECATION")
      packageInfo.versionCode.toLong()
    }
  }

  /** Open Android's system package installer for an update verified by Rust. */
  fun installUpdateApk(apkPath: String): String {
    val apk = File(apkPath)
    if (!apk.isFile) return "error:Downloaded update APK does not exist"

    pendingUpdateApkPath = apkPath
    if (
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        !packageManager.canRequestPackageInstalls()
    ) {
      return try {
        startActivity(
          Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:$packageName"),
          ),
        )
        "permission-required"
      } catch (error: Throwable) {
        pendingUpdateApkPath = null
        "error:${error.message ?: error.javaClass.name}"
      }
    }

    return openPackageInstaller(apk)
  }

  override fun onResume() {
    super.onResume()
    val apkPath = pendingUpdateApkPath ?: return
    if (
      Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
        packageManager.canRequestPackageInstalls()
    ) {
      openPackageInstaller(File(apkPath))
    }
  }

  private fun openPackageInstaller(apk: File): String {
    pendingUpdateApkPath = null
    return try {
      val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", apk)
      startActivity(
        Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        },
      )
      findWebView(findViewById(android.R.id.content))?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('ra-android-installer-opened'));",
        null,
      )
      "installer-started"
    } catch (error: Throwable) {
      "error:${error.message ?: error.javaClass.name}"
    }
  }

  /**
   * The installed apps that accept selected text (`ACTION_PROCESS_TEXT`:
   * offline dictionaries, translators), as the JSON array `text_services.rs`
   * reads: `{package, activity, label, icon}`, sorted by label. Called from
   * Rust (`text_services_list`) on the UI thread. The reader draws its own
   * selection menu, so these appear there instead of in the system text menu;
   * the manifest's `<queries>` entry makes them visible on Android 11+.
   */
  fun textProcessors(): String {
    val query = Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
    val matches =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        packageManager.queryIntentActivities(query, PackageManager.ResolveInfoFlags.of(0))
      } else {
        @Suppress("DEPRECATION")
        packageManager.queryIntentActivities(query, 0)
      }
    val apps =
      matches
        .mapNotNull { match ->
          val info = match.activityInfo ?: return@mapNotNull null
          // Our own app and activities other apps may not start are not offered.
          if (info.packageName == packageName || !info.exported) return@mapNotNull null
          Triple(info, match.loadLabel(packageManager).toString(), match)
        }
        .sortedBy { (_, label, _) -> label.lowercase() }
    val result = org.json.JSONArray()
    for ((info, label, match) in apps) {
      result.put(
        org.json.JSONObject().apply {
          put("package", info.packageName)
          put("activity", info.name)
          put("label", label)
          put("icon", textProcessorIcon(match) ?: org.json.JSONObject.NULL)
        },
      )
    }
    return result.toString()
  }

  /** The app's icon as a PNG data URL at menu size, or null when it can't render. */
  private fun textProcessorIcon(match: ResolveInfo): String? =
    try {
      val size = (resources.displayMetrics.density * 32).toInt().coerceAtLeast(32)
      val bitmap = match.loadIcon(packageManager).toBitmap(size, size)
      val bytes = java.io.ByteArrayOutputStream()
      bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)
      "data:image/png;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
    } catch (error: Throwable) {
      Logger.warn("text processor icon failed for ${match.activityInfo?.packageName}: $error")
      null
    }

  /**
   * Hand `text` to one text-processing app as read-only input — what the
   * system text menu does for the app. Called from Rust (`text_service_open`)
   * on the UI thread. Returns null when the app opened, "missing" when it is
   * no longer installed (the web layer refreshes its list), or the failure.
   */
  fun processText(appPackage: String, activity: String, text: String): String? =
    try {
      startActivity(
        Intent(Intent.ACTION_PROCESS_TEXT).apply {
          setClassName(appPackage, activity)
          type = "text/plain"
          putExtra(Intent.EXTRA_PROCESS_TEXT, text)
          putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        },
      )
      null
    } catch (_: ActivityNotFoundException) {
      "missing"
    } catch (error: Throwable) {
      error.message ?: error.javaClass.name
    }

  /**
   * Offer `text` to the system share sheet, for dictionaries that receive
   * shared text but not `ACTION_PROCESS_TEXT`. Called from Rust
   * (`text_service_share`) on the UI thread; same returns as [processText].
   */
  fun shareText(text: String): String? =
    try {
      val send =
        Intent(Intent.ACTION_SEND).apply {
          type = "text/plain"
          putExtra(Intent.EXTRA_TEXT, text)
        }
      startActivity(Intent.createChooser(send, null))
      null
    } catch (_: ActivityNotFoundException) {
      "missing"
    } catch (error: Throwable) {
      error.message ?: error.javaClass.name
    }

  /** Called from Rust (`book_pick_start`) or the webview JS bridge: launch the system document picker
   *  for book files. The result is parked in [bookPickResult] rather than
   *  pushed to the webview — see that field's comment. */
  @JavascriptInterface
  fun startBookPick(generation: Int) {
    bookPickGeneration = generation
    bookPickResult = null
    runOnUiThread {
      try {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          putExtra(
            Intent.EXTRA_MIME_TYPES,
            // Must cover every importable format (mirror BOOK_FILE_ACCEPT in
            // pick-book-files.ts): SAF greys out anything not listed here.
            // txt/html/cbz/cbr were missing for months after those formats
            // landed — "Android can't import TXT" was this list, not the app.
            // Android's own names for some (application/x-cbz) differ from the
            // registered ones and stand beside them, as in the manifest.
            arrayOf(
              "application/epub+zip",
              "application/pdf",
              "application/x-mobipocket-ebook",
              "application/vnd.amazon.ebook",
              "application/vnd.amazon.mobi8-ebook",
              "application/x-fictionbook+xml",
              "application/x-fictionbook",
              "application/vnd.comicbook+zip",
              "application/x-cbz",
              "application/vnd.comicbook-rar",
              "application/x-cbr",
              "application/x-cb7",
              "application/x-cbt",
              "text/plain",
              "text/html",
              "application/xhtml+xml",
              "text/markdown",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "application/vnd.oasis.opendocument.text",
              "application/rtf",
              "text/rtf",
              "application/octet-stream",
            ),
          )
        }
        @Suppress("DEPRECATION")
        startActivityForResult(intent, BOOK_PICK_REQUEST)
      } catch (error: Throwable) {
        bookPickResult = listOf(
          generation.toString(),
          "__ERROR__:${error.message ?: error.javaClass.name}",
        ).joinToString("\n")
        bookPickGeneration = 0
      }
    }
  }

  /** Called from Rust (`book_pick_poll`) or the webview JS bridge: hand over the parked pick result
   *  (and clear it), or null while the picker is still open. */
  @JavascriptInterface
  fun takeBookPickResult(): String? {
    val result = bookPickResult
    if (result != null) bookPickResult = null
    return result
  }

  /** Plugin resource picker: park the result across webview suspension. */
  @JavascriptInterface
  fun startResourcePick(generation: Int, multiple: Boolean) {
    if (resourcePickGeneration != 0) return
    resourcePickGeneration = generation
    resourcePickResult = null
    runOnUiThread {
      try {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        }
        @Suppress("DEPRECATION")
        startActivityForResult(intent, RESOURCE_PICK_REQUEST)
      } catch (error: Throwable) {
        resourcePickResult = "$generation\n__ERROR__:${error.message ?: error.javaClass.name}"
        resourcePickGeneration = 0
      }
    }
  }

  @JavascriptInterface
  fun takeResourcePickResult(): String? {
    val result = resourcePickResult
    if (result != null) resourcePickResult = null
    return result
  }

  /** Called from Rust (`font_pick_start`) or the webview JS bridge: launch
   *  the system document picker for font files. Result parks in
   *  [fontPickResult]; the webview polls (`font_pick_poll`). */
  @JavascriptInterface
  fun startFontPick(generation: Int) {
    fontPickGeneration = generation
    fontPickResult = null
    runOnUiThread {
      try {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
          putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
          putExtra(
            Intent.EXTRA_MIME_TYPES,
            // Font MIME types are notoriously inconsistent across providers
            // (font/*, application/x-font-*, octet-stream all appear in the
            // wild); the broad list keeps real font files ungreyed. Actual
            // validation is the native magic-byte parse in fonts.rs.
            arrayOf(
              "font/ttf",
              "font/otf",
              "font/woff",
              "font/woff2",
              "font/collection",
              "font/sfnt",
              "application/x-font-ttf",
              "application/x-font-otf",
              "application/x-font-ttc",
              "application/x-font-opentype",
              "application/x-font-truetype",
              "application/x-font-woff",
              "application/x-font-woff2",
              "application/vnd.ms-opentype",
              "application/font-sfnt",
              "application/octet-stream",
            ),
          )
        }
        @Suppress("DEPRECATION")
        startActivityForResult(intent, FONT_PICK_REQUEST)
      } catch (error: Throwable) {
        fontPickResult = listOf(
          generation.toString(),
          "__ERROR__:${error.message ?: error.javaClass.name}",
        ).joinToString("\n")
        fontPickGeneration = 0
      }
    }
  }

  /** Called from Rust (`font_pick_poll`) or the webview JS bridge: hand over
   *  (and clear) the parked pick result, or null while it is still open. */
  @JavascriptInterface
  fun takeFontPickResult(): String? {
    val result = fontPickResult
    if (result != null) fontPickResult = null
    return result
  }

  /** Called from Rust (`book_folder_pick_start`): open the system folder
   *  picker. Once the user picks, the granted tree is walked off the UI
   *  thread and the outcome parked in [folderPickResult]. */
  fun startFolderPick(generation: Int) {
    folderPickGeneration = generation
    folderPickResult = null
    runOnUiThread {
      try {
        @Suppress("DEPRECATION")
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), FOLDER_PICK_REQUEST)
      } catch (error: Throwable) {
        folderPickResult = folderPickOutcome(generation, "error")
          .put("error", error.message ?: error.javaClass.name)
          .toString()
        folderPickGeneration = 0
      }
    }
  }

  /** Called from Rust (`book_folder_pick_poll`): hand over (and clear) the
   *  parked folder pick, or null while it is still in progress. */
  fun takeFolderPickResult(): String? {
    val result = folderPickResult
    if (result != null) folderPickResult = null
    return result
  }

  /** Called from Rust (`export_folder_pick_start`): open the system folder
   *  picker to choose where a bulk book export goes. The outcome (the granted
   *  tree's URI) is parked in [exportFolderPickResult]; Rust turns it into a
   *  single-use grant, so the webview never sees the URI. */
  fun startExportFolderPick(generation: Int) {
    exportFolderPickGeneration = generation
    exportFolderPickResult = null
    runOnUiThread {
      try {
        // A picked tree comes with read and write access for this activity.
        @Suppress("DEPRECATION")
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), EXPORT_FOLDER_PICK_REQUEST)
      } catch (error: Throwable) {
        exportFolderPickResult = folderPickOutcome(generation, "error")
          .put("error", error.message ?: error.javaClass.name)
          .toString()
        exportFolderPickGeneration = 0
      }
    }
  }

  /** Called from Rust (`export_folder_pick_poll`): hand over (and clear) the
   *  parked export-folder pick, or null while the picker is open. */
  fun takeExportFolderPickResult(): String? {
    val result = exportFolderPickResult
    if (result != null) exportFolderPickResult = null
    return result
  }

  private fun onExportFolderPicked(resultCode: Int, data: Intent?) {
    val generation = exportFolderPickGeneration
    exportFolderPickGeneration = 0
    val tree = data?.data
    exportFolderPickResult = if (resultCode != RESULT_OK || tree == null) {
      folderPickOutcome(generation, "cancelled").toString()
    } else {
      folderPickOutcome(generation, "picked").put("tree", tree.toString()).toString()
    }
  }

  /** Called from Rust (`library_export_books`): create an empty document named
   *  [displayName] at the top of the granted [tree]; Rust then writes the
   *  book into it. The provider never replaces an existing file — it picks a
   *  free name ("Title (1).epub") instead. Returns "<uri>\n<name it got>";
   *  throws when the provider refuses. */
  fun createExportDocument(tree: String, mimeType: String, displayName: String): String {
    val treeUri = Uri.parse(tree)
    val parent = android.provider.DocumentsContract.buildDocumentUriUsingTree(
      treeUri,
      android.provider.DocumentsContract.getTreeDocumentId(treeUri),
    )
    val created = android.provider.DocumentsContract.createDocument(
      contentResolver,
      parent,
      mimeType.ifEmpty { "application/octet-stream" },
      displayName,
    ) ?: throw IllegalStateException("the document provider did not create $displayName")
    val name = queryDisplayName(created) ?: displayName
    return "$created\n$name"
  }

  /** Called from Rust when writing a created export document failed: remove
   *  it so no partial book is left behind. */
  fun deleteExportDocument(uri: String): Boolean =
    android.provider.DocumentsContract.deleteDocument(contentResolver, Uri.parse(uri))

  /** Called from Rust (`plugin_folders/android.rs`), like every
   *  `pluginFolder…` below: open the system folder picker. */
  fun startPluginFolderPick(generation: Int) {
    val intent = PluginFolders.pickIntent(generation)
    runOnUiThread {
      try {
        @Suppress("DEPRECATION")
        startActivityForResult(intent, PLUGIN_FOLDER_PICK_REQUEST)
      } catch (error: Throwable) {
        PluginFolders.failed(error)
      }
    }
  }

  fun takePluginFolderPick(): String? = PluginFolders.takePick()
  fun pluginFolderGiveUp(tree: String) = PluginFolders.giveUp(this, tree)
  fun pluginFolderCheck(tree: String) = PluginFolders.check(this, tree)
  fun pluginFolderEntries(tree: String, path: String): String = PluginFolders.entries(this, tree, path)
  fun pluginFolderOpen(tree: String, path: String): Int = PluginFolders.open(this, tree, path)
  fun pluginFolderOverwrite(tree: String, path: String): Int = PluginFolders.overwrite(this, tree, path)
  fun pluginFolderCreate(tree: String, path: String): Int = PluginFolders.create(this, tree, path)
  fun pluginFolderRemove(tree: String, path: String) = PluginFolders.remove(this, tree, path)

  private fun folderPickOutcome(generation: Int, status: String) =
    org.json.JSONObject().put("generation", generation).put("status", status)

  private fun onFolderPicked(resultCode: Int, data: Intent?) {
    val generation = folderPickGeneration
    folderPickGeneration = 0
    val tree = data?.data
    if (resultCode != RESULT_OK || tree == null) {
      folderPickResult = folderPickOutcome(generation, "cancelled").toString()
      return
    }
    // A big library is thousands of provider queries: never on the UI thread.
    Thread {
      folderPickResult = try {
        walkBookFolder(tree, generation).toString()
      } catch (error: Throwable) {
        folderPickOutcome(generation, "error").put("error", error.message ?: error.javaClass.name).toString()
      }
    }.start()
  }

  /** Every importable book below the picked tree, as document URIs plus their
   *  `/`-separated path under it. Skips dotfiles, dot-folders and `__MACOSX`
   *  like the desktop walk; stops (truncated) past FOLDER_PICK_MAX_BOOKS. */
  private fun walkBookFolder(tree: Uri, generation: Int): org.json.JSONObject {
    val rootId = android.provider.DocumentsContract.getTreeDocumentId(tree)
    val rootName = queryDisplayName(
      android.provider.DocumentsContract.buildDocumentUriUsingTree(tree, rootId)
    ) ?: rootId.substringAfterLast(':').substringAfterLast('/')
    val files = org.json.JSONArray()
    var truncated = false
    val pending = ArrayDeque<Pair<String, List<String>>>()
    pending.addLast(rootId to emptyList())
    val columns = arrayOf(
      android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      android.provider.DocumentsContract.Document.COLUMN_MIME_TYPE,
      android.provider.DocumentsContract.Document.COLUMN_SIZE,
    )
    walk@ while (pending.isNotEmpty()) {
      val (documentId, segments) = pending.removeLast()
      val children = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(tree, documentId)
      // An unreadable subfolder costs only its own books.
      val cursor = contentResolver.query(children, columns, null, null, null) ?: continue
      try {
        while (cursor.moveToNext()) {
          val childId = cursor.getString(0) ?: continue
          val name = cursor.getString(1) ?: continue
          if (name.startsWith('.') || name == "__MACOSX") continue
          val mime = cursor.getString(2)
          if (mime == android.provider.DocumentsContract.Document.MIME_TYPE_DIR) {
            if (segments.size + 1 < FOLDER_PICK_MAX_DEPTH) pending.addLast(childId to segments + name)
            continue
          }
          val lower = name.lowercase()
          if (FOLDER_BOOK_SUFFIXES.none { lower.endsWith(it) }) continue
          if (files.length() == FOLDER_PICK_MAX_BOOKS) {
            truncated = true
            break@walk
          }
          val size = if (cursor.isNull(3)) -1L else cursor.getLong(3)
          files.put(
            org.json.JSONObject()
              .put("path", android.provider.DocumentsContract.buildDocumentUriUsingTree(tree, childId).toString())
              .put("relativePath", (segments + name).joinToString("/"))
              .put("size", size)
          )
        }
      } finally {
        cursor.close()
      }
    }
    return folderPickOutcome(generation, "picked")
      .put("rootName", rootName)
      .put("files", files)
      .put("truncated", truncated)
  }

  private fun queryDisplayName(uri: Uri): String? = try {
    contentResolver.query(
      uri,
      arrayOf(android.provider.OpenableColumns.DISPLAY_NAME),
      null,
      null,
      null,
    )?.use { cursor -> if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getString(0) else null }
  } catch (_: Throwable) {
    // The tree's own name is cosmetic: fall back to its document id.
    null
  }

  @Deprecated("classic result API is intentional here")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    @Suppress("DEPRECATION")
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == FOLDER_PICK_REQUEST) {
      onFolderPicked(resultCode, data)
      return
    }
    if (requestCode == EXPORT_FOLDER_PICK_REQUEST) {
      onExportFolderPicked(resultCode, data)
      return
    }
    if (requestCode == PLUGIN_FOLDER_PICK_REQUEST) {
      PluginFolders.picked(this, if (resultCode == RESULT_OK) data else null)
      return
    }
    if (requestCode == RESOURCE_PICK_REQUEST) {
      val uris = mutableListOf<Uri>()
      if (resultCode == RESULT_OK && data != null) {
        val clip = data.clipData
        if (clip != null) {
          for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
        } else {
          data.data?.let { uris.add(it) }
        }
      }
      resourcePickResult = (listOf(resourcePickGeneration.toString()) + uris.map { describePick(it) }).joinToString("\n")
      resourcePickGeneration = 0
      return
    }
    if (requestCode == FONT_PICK_REQUEST) {
      val uris = mutableListOf<Uri>()
      if (resultCode == RESULT_OK && data != null) {
        val clip = data.clipData
        if (clip != null) {
          for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
        } else {
          data.data?.let { uris.add(it) }
        }
      }
      val picks = uris.map { uri -> describePick(uri) }
      fontPickResult = (listOf(fontPickGeneration.toString()) + picks).joinToString("\n")
      fontPickGeneration = 0
      return
    }
    if (requestCode != BOOK_PICK_REQUEST) return
    val uris = mutableListOf<Uri>()
    if (resultCode == RESULT_OK && data != null) {
      val clip = data.clipData
      if (clip != null) {
        for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
      } else {
        data.data?.let { uris.add(it) }
      }
    }
    val picks = uris.map { uri -> describePick(uri) }
    bookPickResult = (listOf(bookPickGeneration.toString()) + picks).joinToString("\n")
    bookPickGeneration = 0
  }

  /** [describePick] for a document another app opened in ReadAware or shared
   *  to it. Called from Rust's pool (external_open.rs), never the UI thread. */
  fun describeDocument(uri: String): String = describePick(Uri.parse(uri))

  /** "<uri>\t<displayName>\t<size>" — name empty / size -1 when the provider
   *  won't say. Tabs cannot survive inside either field: URIs are encoded,
   *  and a display name containing a tab is sanitized rather than parked. */
  private fun describePick(uri: Uri): String {
    var name = ""
    var size = -1L
    try {
      contentResolver.query(
        uri,
        arrayOf(
          android.provider.OpenableColumns.DISPLAY_NAME,
          android.provider.OpenableColumns.SIZE,
        ),
        null,
        null,
        null,
      )?.use { cursor ->
        if (cursor.moveToFirst()) {
          val nameIndex = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
          if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
            name = cursor.getString(nameIndex).replace('\t', ' ').replace('\n', ' ')
          }
          val sizeIndex = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE)
          if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
        }
      }
    } catch (_: Throwable) {
      // A provider that refuses to answer still yields a usable pick.
    }
    return "$uri\t$name\t$size"
  }

  /**
   * While captured, relay volume-key presses to the reader: volume down as
   * "next", volume up as "prev" (the e-reader convention; the web layer may
   * flip the pair per the reader's volume-key direction preference).
   * Key auto-repeat comes through as repeated ACTION_DOWNs, so holding a key
   * steps continuously. Both actions are consumed so the volume HUD stays away;
   * everything else falls through to the system.
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val isVolumeKey =
      event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ||
        event.keyCode == KeyEvent.KEYCODE_VOLUME_UP
    if (!volumeKeysCaptured || !isVolumeKey) return super.dispatchKeyEvent(event)
    if (event.action == KeyEvent.ACTION_DOWN) {
      val direction = if (event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) "next" else "prev"
      // Keep the event name in step with platform/volume-keys.ts.
      findWebView(findViewById(android.R.id.content))?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('ra-volume-step', { detail: '$direction' }));",
        null,
      )
    }
    return true
  }

  private fun installBookPickBridge() {
    val root = findViewById<View>(android.R.id.content)
    fun install(attemptsLeft: Int) {
      val webView = findWebView(root)
      if (webView != null) {
        webView.addJavascriptInterface(this, "ReadAwareAndroid")
        return
      }
      if (attemptsLeft > 0) root.postDelayed({ install(attemptsLeft - 1) }, 50)
    }
    install(20)
  }

  /** Push the system-bar + cutout insets into the web layer's CSS variables. */
  private fun applySafeAreaToWebView(insets: WindowInsetsCompat) {
    val barTypes = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
    val bars = insets.getInsets(barTypes)
    // The top inset with the status bar shown, hidden or not: the reader lays
    // its pages out against it, so hiding the bar does not reflow the book.
    val fullTop = insets.getInsetsIgnoringVisibility(barTypes).top
    // While the IME is up, the content view is already padded past it (see the
    // insets listener), so the webview's bottom edge sits above the keyboard —
    // and above the nav bar the keyboard covers. Keeping the nav-bar value in
    // --ra-safe-bottom would double the clearance under bottom-anchored chrome.
    val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
    val safeBottom = maxOf(bars.bottom - ime.bottom, 0)
    // WebView CSS pixels are physical pixels over the display density.
    val density = resources.displayMetrics.density
    val js = """
      (function () {
        var s = document.documentElement.style;
        s.setProperty('--ra-safe-top', '${bars.top / density}px');
        s.setProperty('--ra-safe-top-full', '${maxOf(bars.top, fullTop) / density}px');
        s.setProperty('--ra-safe-right', '${bars.right / density}px');
        s.setProperty('--ra-safe-bottom', '${safeBottom / density}px');
        s.setProperty('--ra-safe-left', '${bars.left / density}px');
      })();
    """.trimIndent()
    findWebView(findViewById(android.R.id.content))?.evaluateJavascript(js, null)
  }

  private fun findWebView(root: View): WebView? {
    if (root is WebView) return root
    if (root is ViewGroup) {
      for (i in 0 until root.childCount) {
        findWebView(root.getChildAt(i))?.let { return it }
      }
    }
    return null
  }
}

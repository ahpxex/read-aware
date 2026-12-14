package com.readaware.app

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * The reading notifications on Android (`reminders_mobile.rs` hands over the
 * plan): the evening summary, the weekly review and the nudge after a few
 * days without reading, each a one-off at an instant with its text already
 * written. Rust re-plans them whenever reading changes their wording.
 *
 * Like [ReminderAlarms], everything needed to post them lives here, in
 * SharedPreferences, so they come with the app not running and are armed
 * again after a reboot, an update or a clock change. They come on a channel
 * of their own ("Reading"), at default importance: no heads-up, and a reader
 * can silence them in system settings without touching reminders.
 */
object ReadingNotifications {
  private const val TAG = "ReadingNotifications"
  private const val PREFS = "reading-notifications"
  private const val KEY_PLAN = "plan"
  private const val CHANNEL_ID = "reading"
  /** Tag the posted notifications, so the notification plugin (which
   * dismisses by bare id) never takes one away. */
  private const val NOTIFICATION_TAG = "reading"

  const val ACTION_FIRE = "com.readaware.app.reading-notification.FIRE"
  private const val EXTRA_ID = "id"

  /** One notification as `reminder_delivery::native_reading_plan` writes it. */
  data class Notice(val id: Int, val at: Long, val title: String, val body: String?, val link: String) {
    fun toJson(): JSONObject = JSONObject().apply {
      put("id", id)
      put("at", at)
      put("title", title)
      body?.let { put("body", it) }
      put("link", link)
    }

    companion object {
      fun fromJson(json: JSONObject) = Notice(
        id = json.getInt("id"),
        at = json.getLong("at"),
        title = json.getString("title"),
        body = if (json.has("body") && !json.isNull("body")) json.getString("body") else null,
        link = json.getString("link"),
      )
    }
  }

  private data class Plan(val channel: String, val notices: List<Notice>)

  /** Replace every reading notification with `json`'s. Answers `{}`. */
  @Synchronized
  fun replace(context: Context, json: String): String {
    val plan = parse(JSONObject(json))
    stored(context)?.notices?.forEach { cancel(context, it.id) }
    save(context, plan)
    val now = System.currentTimeMillis()
    plan.notices.filter { it.at > now }.forEach { arm(context, it) }
    return "{}"
  }

  /** Re-arm what is stored: after a reboot, an update, a clock or zone
   * change, or a start after a force stop. */
  @Synchronized
  fun restore(context: Context) {
    val now = System.currentTimeMillis()
    stored(context)?.notices?.filter { it.at > now }?.forEach { arm(context, it) }
  }

  /** A notification's time came: post it. */
  @Synchronized
  fun fire(context: Context, id: Int) {
    val plan = stored(context) ?: return
    val notice = plan.notices.firstOrNull { it.id == id } ?: return
    val notifications = NotificationManagerCompat.from(context)
    if (!notifications.areNotificationsEnabled()) {
      Log.w(TAG, "reading notification $id came but notifications are off")
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      // Creating it again only renames it: its importance is the reader's.
      context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, plan.channel, NotificationManager.IMPORTANCE_DEFAULT),
      )
    }
    // The lock screen follows the reader's setting: when it hides sensitive
    // content, it shows only the channel's name, never a book's title.
    val public = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_reading)
      .setContentTitle(plan.channel)
      .build()
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_reading)
      .setContentTitle(notice.title)
      .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(public)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setAutoCancel(true)
      .setContentIntent(openIntent(context, notice))
    notice.body?.let {
      builder.setContentText(it)
      builder.setStyle(NotificationCompat.BigTextStyle().bigText(it))
    }
    try {
      notifications.notify(NOTIFICATION_TAG, notice.id, builder.build())
    } catch (error: SecurityException) {
      Log.w(TAG, "reading notification $id could not be shown: $error")
    }
  }

  // ── Intents ─────────────────────────────────────────────────────────────

  private val immutable = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

  private fun fireIntent(context: Context, id: Int): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      id,
      Intent(context, ReminderAlarmReceiver::class.java).setAction(ACTION_FIRE).putExtra(EXTRA_ID, id),
      immutable,
    )

  /** Opens the app at the notice's target: its app link, which the webview
   * follows like a tapped notification. */
  private fun openIntent(context: Context, notice: Notice): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(notice.link), context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, notice.id, intent, immutable)
  }

  /** On time when exact alarms are allowed (as for reminders), otherwise when
   * Android's inexact scheduling lets it. */
  private fun arm(context: Context, notice: Notice) {
    val manager = context.getSystemService(AlarmManager::class.java)
    val operation = fireIntent(context, notice.id)
    try {
      if (ReminderAlarms.permission(context) == 2) {
        manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, notice.at, operation)
        return
      }
    } catch (error: SecurityException) {
      Log.w(TAG, "reading notification ${notice.id} could not be set exactly: $error")
    }
    manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, notice.at, operation)
  }

  private fun cancel(context: Context, id: Int) {
    context.getSystemService(AlarmManager::class.java).cancel(fireIntent(context, id))
  }

  // ── Storage ─────────────────────────────────────────────────────────────

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun parse(json: JSONObject): Plan {
    val notices = json.getJSONArray("notices")
    return Plan(
      channel = json.optString("channel", "Reading"),
      notices = (0 until notices.length()).map { Notice.fromJson(notices.getJSONObject(it)) },
    )
  }

  private fun stored(context: Context): Plan? = try {
    prefs(context).getString(KEY_PLAN, null)?.let { parse(JSONObject(it)) }
  } catch (error: org.json.JSONException) {
    Log.w(TAG, "stored reading notifications unreadable: $error")
    null
  }

  private fun save(context: Context, plan: Plan) {
    val json = JSONObject().apply {
      put("channel", plan.channel)
      put("notices", JSONArray().apply { plan.notices.forEach { put(it.toJson()) } })
    }
    prefs(context).edit().putString(KEY_PLAN, json.toString()).apply()
  }
}

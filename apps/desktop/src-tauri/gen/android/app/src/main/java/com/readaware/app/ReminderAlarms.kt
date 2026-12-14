package com.readaware.app

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/**
 * Every reminder's schedule on Android (`reminders_mobile.rs` hands over the
 * plan), alarm or not.
 *
 * With exact alarms allowed, an alarm reminder is set with
 * `AlarmManager.setAlarmClock`: on time through Doze, the next one shown in
 * the status bar. When it fires, [ReminderAlarmReceiver] posts a notification
 * on the alarm stream that rings until the reader stops it, snoozes it or
 * opens the app. Every other reminder, and an alarm reminder while exact
 * alarms are not allowed, posts a plain reminder notification: armed exactly
 * when allowed, otherwise when Android's inexact scheduling lets it (up to
 * an hour late).
 *
 * Everything needed to ring lives here, in SharedPreferences: the process may
 * be dead when a reminder fires or the device boots, so nothing on this path
 * reaches Rust, SQLite or the webview. A repeating reminder is one-shot to
 * Android, so firing arms its next time; a reboot, an app update, a clock or
 * zone change, exact alarms being allowed, or the app starting after a force
 * stop re-arms them all.
 */
object ReminderAlarms {
  private const val TAG = "ReminderAlarms"
  private const val PREFS = "reminder-alarms"
  private const val KEY_PLAN = "plan"
  private const val KEY_SNOOZES = "snoozes"
  private const val CHANNEL_ID = "reminder-alarms"
  private const val REMINDER_CHANNEL_ID = "reminders"
  /** Tag the posted notifications, so the notification plugin (which
   * dismisses by bare id) never takes one away. */
  private const val NOTIFICATION_TAG = "reminder-alarm"
  private const val REMINDER_TAG = "reminder"
  /** How long an unanswered alarm rings before it gives up. */
  private const val RING_FOR_MS = 10 * 60 * 1000L

  const val ACTION_FIRE = "com.readaware.app.reminder-alarm.FIRE"
  const val ACTION_FIRE_SNOOZED = "com.readaware.app.reminder-alarm.FIRE_SNOOZED"
  const val ACTION_STOP = "com.readaware.app.reminder-alarm.STOP"
  const val ACTION_SNOOZE = "com.readaware.app.reminder-alarm.SNOOZE"
  private const val EXTRA_ID = "id"

  /** One reminder as `reminder_delivery::native_alarm_plan` writes it. */
  data class Alarm(
    val id: Int,
    /** Rings as an alarm (when exact alarms are allowed); otherwise plain. */
    val alarm: Boolean,
    val reminderId: String,
    val title: String,
    val body: String?,
    val bookId: String?,
    /** A one-off's instant (Unix ms). */
    val at: Long?,
    /** A repeating alarm's Sunday-first weekday (1 = Sunday), or every day. */
    val weekday: Int?,
    val hour: Int?,
    val minute: Int?,
  ) {
    fun toJson(): JSONObject = JSONObject().apply {
      put("id", id)
      put("alarm", alarm)
      put("reminderId", reminderId)
      put("title", title)
      body?.let { put("body", it) }
      bookId?.let { put("bookId", it) }
      at?.let { put("at", it) }
      weekday?.let { put("weekday", it) }
      hour?.let { put("hour", it) }
      minute?.let { put("minute", it) }
    }

    companion object {
      fun fromJson(json: JSONObject) = Alarm(
        id = json.getInt("id"),
        alarm = json.optBoolean("alarm", true),
        reminderId = json.getString("reminderId"),
        title = json.getString("title"),
        body = json.optStringOrNull("body"),
        bookId = json.optStringOrNull("bookId"),
        at = if (json.has("at")) json.getLong("at") else null,
        weekday = if (json.has("weekday")) json.getInt("weekday") else null,
        hour = if (json.has("hour")) json.getInt("hour") else null,
        minute = if (json.has("minute")) json.getInt("minute") else null,
      )
    }
  }

  private data class Labels(
    val stop: String,
    val snooze: String,
    val snoozeMinutes: Int,
    val channel: String,
    val reminderChannel: String,
  )

  private data class Plan(val labels: Labels, val openLink: String, val alarms: List<Alarm>)

  /** A snoozed alarm rings once more at `at`, whatever the plan does meanwhile. */
  private data class Snooze(val alarm: Alarm, val at: Long)

  // ── Permission ──────────────────────────────────────────────────────────

  /** 2 when exact alarms may be set, 0 when the reader has turned them off:
   * `reminders_mobile::AlarmAccess` codes. Always 2 before Android 12 and from
   * Android 13 (USE_EXACT_ALARM, granted at install); only Android 12's
   * SCHEDULE_EXACT_ALARM can be turned off (see the manifest). */
  fun permission(context: Context): Int =
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager(context).canScheduleExactAlarms()) 2 else 0

  /** Opens the system screen where the reader allows this app's alarms. */
  fun requestPermission(context: Context): Int {
    if (permission(context) == 2 || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return permission(context)
    val intent = Intent(
      android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
      Uri.parse("package:${context.packageName}"),
    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
    return permission(context)
  }

  // ── The plan ────────────────────────────────────────────────────────────

  /**
   * Replace every reminder with `json`'s. Answers `{"fallback":[]}`: nothing
   * is left for Rust to schedule, since what cannot ring as an alarm rings
   * here as a plain reminder.
   */
  @Synchronized
  fun replace(context: Context, json: String): String {
    val plan = parsePlan(JSONObject(json))
    stored(context)?.alarms?.forEach { cancel(context, it.id, ACTION_FIRE) }
    save(context, plan)
    val now = System.currentTimeMillis()
    for (alarm in plan.alarms) {
      nextTrigger(alarm, now)?.let { arm(context, alarm, it, ACTION_FIRE) }
    }
    return JSONObject().put("fallback", JSONArray()).toString()
  }

  /** Re-arm everything stored: after a reboot, an update, a clock or zone
   * change, exact alarms being allowed, or a start after a force stop. */
  @Synchronized
  fun restore(context: Context) {
    val now = System.currentTimeMillis()
    stored(context)?.alarms?.forEach { alarm ->
      nextTrigger(alarm, now)?.let { arm(context, alarm, it, ACTION_FIRE) }
    }
    for (snooze in snoozes(context)) {
      if (snooze.at > now) arm(context, snooze.alarm, snooze.at, ACTION_FIRE_SNOOZED)
    }
  }

  /** The next time `alarm` rings after `now`; null for a one-off already past. */
  fun nextTrigger(alarm: Alarm, now: Long, calendar: Calendar = Calendar.getInstance()): Long? {
    alarm.at?.let { return if (it > now) it else null }
    val hour = alarm.hour ?: return null
    val minute = alarm.minute ?: return null
    calendar.timeInMillis = now
    val wallClock = {
      calendar.set(Calendar.HOUR_OF_DAY, hour)
      calendar.set(Calendar.MINUTE, minute)
      calendar.set(Calendar.SECOND, 0)
      calendar.set(Calendar.MILLISECOND, 0)
    }
    wallClock()
    val weekday = alarm.weekday
    if (weekday != null) {
      calendar.add(Calendar.DAY_OF_YEAR, (weekday - calendar.get(Calendar.DAY_OF_WEEK) + 7) % 7)
      wallClock()
    }
    if (calendar.timeInMillis <= now) {
      calendar.add(Calendar.DAY_OF_YEAR, if (weekday != null) 7 else 1)
      wallClock()
    }
    return calendar.timeInMillis
  }

  // ── Ringing ─────────────────────────────────────────────────────────────

  /** A reminder fired: ring it, and arm a repeating one's next time. A
   * snooze was an alarm's; anything else rings as an alarm only while exact
   * alarms are allowed, as it was armed. */
  @Synchronized
  fun fire(context: Context, id: Int, snoozed: Boolean) {
    val plan = stored(context) ?: return
    if (snoozed) {
      val all = snoozes(context)
      val match = all.firstOrNull { it.alarm.id == id } ?: return
      saveSnoozes(context, all.filter { it.alarm.id != id })
      ring(context, match.alarm, plan)
      return
    }
    val match = plan.alarms.firstOrNull { it.id == id } ?: return
    if (match.at == null) {
      nextTrigger(match, System.currentTimeMillis() + 1000)?.let { arm(context, match, it, ACTION_FIRE) }
    }
    if (match.alarm && permission(context) == 2) ring(context, match, plan) else notify(context, match, plan)
  }

  fun stop(context: Context, id: Int) {
    NotificationManagerCompat.from(context).cancel(NOTIFICATION_TAG, id)
  }

  /** Ring once more in the plan's snooze minutes, on this device only. */
  @Synchronized
  fun snooze(context: Context, id: Int) {
    stop(context, id)
    val plan = stored(context) ?: return
    val alarm = plan.alarms.firstOrNull { it.id == id }
      ?: snoozes(context).firstOrNull { it.alarm.id == id }?.alarm
      ?: return
    val at = System.currentTimeMillis() + plan.labels.snoozeMinutes * 60_000L
    saveSnoozes(context, snoozes(context).filter { it.alarm.id != id } + Snooze(alarm, at))
    arm(context, alarm, at, ACTION_FIRE_SNOOZED)
  }

  private fun ring(context: Context, alarm: Alarm, plan: Plan) {
    val notifications = NotificationManagerCompat.from(context)
    if (!notifications.areNotificationsEnabled()) {
      Log.w(TAG, "alarm ${alarm.id} fired but notifications are off")
      return
    }
    val alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
      ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
    ensureChannel(context, plan.labels.channel, alarmSound)
    val stop = actionIntent(context, alarm.id, ACTION_STOP)
    val snooze = actionIntent(context, alarm.id, ACTION_SNOOZE)
    // The lock screen follows the reader's setting: when it hides sensitive
    // content, it shows only "Alarms", still with the buttons that answer it.
    val public = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_reminder_alarm)
      .setContentTitle(plan.labels.channel)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .addAction(0, plan.labels.stop, stop)
      .addAction(0, plan.labels.snooze, snooze)
      .build()
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_reminder_alarm)
      .setContentTitle(alarm.title)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(public)
      .setOngoing(true)
      .setAutoCancel(true)
      .setTimeoutAfter(RING_FOR_MS)
      .setContentIntent(openIntent(context, alarm, plan.openLink))
      .addAction(0, plan.labels.stop, stop)
      .addAction(0, plan.labels.snooze, snooze)
    alarm.body?.let { builder.setContentText(it) }
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      // Before channels the notification itself names its sound and stream.
      @Suppress("DEPRECATION")
      builder.setSound(alarmSound, AudioManager.STREAM_ALARM)
      builder.setVibrate(longArrayOf(0, 600, 400, 600))
    }
    val notification = builder.build()
    // Repeat the sound until the reader answers (or the timeout).
    notification.flags = notification.flags or Notification.FLAG_INSISTENT
    try {
      notifications.notify(NOTIFICATION_TAG, alarm.id, notification)
    } catch (error: SecurityException) {
      Log.w(TAG, "alarm ${alarm.id} could not ring: $error")
    }
  }

  /** A plain reminder: one notification with the default sound, which opens
   * the app at the reminder. */
  private fun notify(context: Context, alarm: Alarm, plan: Plan) {
    val notifications = NotificationManagerCompat.from(context)
    if (!notifications.areNotificationsEnabled()) {
      Log.w(TAG, "reminder ${alarm.id} fired but notifications are off")
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
        NotificationChannel(REMINDER_CHANNEL_ID, plan.labels.reminderChannel, NotificationManager.IMPORTANCE_HIGH),
      )
    }
    val public = NotificationCompat.Builder(context, REMINDER_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_reminder)
      .setContentTitle(plan.labels.reminderChannel)
      .build()
    val builder = NotificationCompat.Builder(context, REMINDER_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_reminder)
      .setContentTitle(alarm.title)
      .setCategory(NotificationCompat.CATEGORY_REMINDER)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(public)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setAutoCancel(true)
      .setContentIntent(openIntent(context, alarm, plan.openLink))
    alarm.body?.let { builder.setContentText(it) }
    try {
      notifications.notify(REMINDER_TAG, alarm.id, builder.build())
    } catch (error: SecurityException) {
      Log.w(TAG, "reminder ${alarm.id} could not be shown: $error")
    }
  }

  private fun ensureChannel(context: Context, name: String, sound: Uri?) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    // Creating it again only renames it: its sound and importance are the
    // reader's from the first creation on.
    val channel = NotificationChannel(CHANNEL_ID, name, NotificationManager.IMPORTANCE_HIGH).apply {
      setSound(
        sound,
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_ALARM)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build(),
      )
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 600, 400, 600)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }
    manager.createNotificationChannel(channel)
  }

  // ── Intents ─────────────────────────────────────────────────────────────

  private val immutable = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

  private fun fireIntent(context: Context, id: Int, action: String): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      id,
      Intent(context, ReminderAlarmReceiver::class.java).setAction(action).putExtra(EXTRA_ID, id),
      immutable,
    )

  private fun actionIntent(context: Context, id: Int, action: String): PendingIntent = fireIntent(context, id, action)

  /** Opens the app at the reminder: its app link, which the webview follows
   * like a tapped reminder notification. */
  private fun openIntent(context: Context, alarm: Alarm, openLink: String): PendingIntent {
    val link = Uri.parse("$openLink/${Uri.encode(alarm.reminderId)}").buildUpon()
    alarm.bookId?.let { link.appendQueryParameter("book", it) }
    val intent = Intent(Intent.ACTION_VIEW, link.build(), context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, alarm.id, intent, immutable)
  }

  /** What the status bar's alarm icon opens: the app. */
  private fun showIntent(context: Context, alarm: Alarm): PendingIntent {
    val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(context, alarm.id, intent, immutable)
  }

  /** Arm `alarm` to fire at `at`: as an alarm clock when it is an alarm (or
   * its snooze) and exact alarms are allowed, exactly when they are, and
   * otherwise inexactly, which Android may hold back up to an hour. */
  private fun arm(context: Context, alarm: Alarm, at: Long, action: String) {
    val manager = alarmManager(context)
    val operation = fireIntent(context, alarm.id, action)
    try {
      if (permission(context) == 2) {
        if (alarm.alarm || action == ACTION_FIRE_SNOOZED) {
          manager.setAlarmClock(AlarmManager.AlarmClockInfo(at, showIntent(context, alarm)), operation)
        } else {
          manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, operation)
        }
        return
      }
    } catch (error: SecurityException) {
      // Exact alarms were disallowed between the check and the call.
      Log.w(TAG, "reminder ${alarm.id} could not be set exactly: $error")
    }
    manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, operation)
  }

  private fun cancel(context: Context, id: Int, action: String) {
    alarmManager(context).cancel(fireIntent(context, id, action))
  }

  private fun alarmManager(context: Context) = context.getSystemService(AlarmManager::class.java)

  // ── Storage ─────────────────────────────────────────────────────────────

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun parsePlan(json: JSONObject): Plan {
    val labels = json.getJSONObject("labels")
    val alarms = json.getJSONArray("alarms")
    return Plan(
      Labels(
        stop = labels.getString("stop"),
        snooze = labels.getString("snooze"),
        snoozeMinutes = labels.getInt("snoozeMinutes").coerceIn(1, 60),
        channel = labels.getString("channel"),
        reminderChannel = labels.optString("reminderChannel", "Reminders"),
      ),
      openLink = json.getString("openLink"),
      alarms = (0 until alarms.length()).map { Alarm.fromJson(alarms.getJSONObject(it)) },
    )
  }

  private fun stored(context: Context): Plan? = try {
    prefs(context).getString(KEY_PLAN, null)?.let { parsePlan(JSONObject(it)) }
  } catch (error: org.json.JSONException) {
    Log.w(TAG, "stored alarms unreadable: $error")
    null
  }

  private fun save(context: Context, plan: Plan) {
    val json = JSONObject().apply {
      put(
        "labels",
        JSONObject().apply {
          put("stop", plan.labels.stop)
          put("snooze", plan.labels.snooze)
          put("snoozeMinutes", plan.labels.snoozeMinutes)
          put("channel", plan.labels.channel)
          put("reminderChannel", plan.labels.reminderChannel)
        },
      )
      put("openLink", plan.openLink)
      put("alarms", JSONArray().apply { plan.alarms.forEach { put(it.toJson()) } })
    }
    prefs(context).edit().putString(KEY_PLAN, json.toString()).apply()
  }

  private fun snoozes(context: Context): List<Snooze> = try {
    val array = JSONArray(prefs(context).getString(KEY_SNOOZES, "[]"))
    (0 until array.length()).map {
      val entry = array.getJSONObject(it)
      Snooze(Alarm.fromJson(entry.getJSONObject("alarm")), entry.getLong("at"))
    }.filter { it.at > System.currentTimeMillis() - RING_FOR_MS }
  } catch (error: org.json.JSONException) {
    Log.w(TAG, "stored snoozes unreadable: $error")
    emptyList()
  }

  private fun saveSnoozes(context: Context, snoozes: List<Snooze>) {
    val array = JSONArray().apply {
      snoozes.forEach { put(JSONObject().put("alarm", it.alarm.toJson()).put("at", it.at)) }
    }
    prefs(context).edit().putString(KEY_SNOOZES, array.toString()).apply()
  }

}

private fun JSONObject.optStringOrNull(key: String): String? = if (has(key) && !isNull(key)) getString(key) else null

/** Reminders and reading notifications firing, the alarm notification's
 * buttons, and the moments every one of them must be armed again. */
class ReminderAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.getIntExtra("id", 0)
    when (intent.action) {
      ReminderAlarms.ACTION_FIRE -> ReminderAlarms.fire(context, id, snoozed = false)
      ReminderAlarms.ACTION_FIRE_SNOOZED -> ReminderAlarms.fire(context, id, snoozed = true)
      ReminderAlarms.ACTION_STOP -> ReminderAlarms.stop(context, id)
      ReminderAlarms.ACTION_SNOOZE -> ReminderAlarms.snooze(context, id)
      ReadingNotifications.ACTION_FIRE -> ReadingNotifications.fire(context, id)
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED,
      AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED,
      -> {
        ReminderAlarms.restore(context)
        ReadingNotifications.restore(context)
      }
    }
  }
}

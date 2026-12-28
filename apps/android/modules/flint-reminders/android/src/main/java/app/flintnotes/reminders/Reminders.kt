package app.flintnotes.reminders

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import java.util.TimeZone
import org.json.JSONArray
import org.json.JSONObject

/**
 * Flint's reminders on Android (MOB-08, D-165, docs/05 §8): what is scheduled, kept in the app's
 * own preferences so a reboot or an app update can schedule it again, and what the user did from a
 * notification (Done, Snooze) while Flint wasn't running, for Flint to apply when it next runs.
 */
data class Reminder(
  val id: String,
  val at: Long,
  val title: String,
  val text: String,
  /** The task's list, shown after Flint's name. */
  val list: String,
  /** The phone's offset from UTC at that time: a reminder is a local time (docs/04 §3). */
  val offset: Long = TimeZone.getDefault().getOffset(at).toLong(),
)

object Reminders {
  const val CHANNEL = "reminders"
  const val FIRE = "app.flintnotes.reminders.FIRE"
  const val DONE = "app.flintnotes.reminders.DONE"
  const val SNOOZE = "app.flintnotes.reminders.SNOOZE"
  private const val PREFS = "flint-reminders"
  private const val SCHEDULED = "scheduled"
  private const val ACTIONS = "actions"
  private const val SNOOZE_MINUTES = "snooze-minutes"

  /** Every reminder's notification has this number; its ID is the tag, so no two are confused. */
  const val NOTIFICATION = 1

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun all(context: Context): MutableMap<String, Reminder> {
    val out = mutableMapOf<String, Reminder>()
    val json = JSONObject(prefs(context).getString(SCHEDULED, "{}") ?: "{}")
    for (id in json.keys()) {
      val entry = json.getJSONObject(id)
      out[id] =
        Reminder(
          id,
          entry.getLong("at"),
          entry.optString("title"),
          entry.optString("text"),
          entry.optString("list"),
          entry.optLong("offset", TimeZone.getDefault().getOffset(entry.getLong("at")).toLong()),
        )
    }
    return out
  }

  private fun save(context: Context, reminders: Map<String, Reminder>) {
    val json = JSONObject()
    for (reminder in reminders.values) {
      json.put(
        reminder.id,
        JSONObject()
          .put("at", reminder.at)
          .put("title", reminder.title)
          .put("text", reminder.text)
          .put("list", reminder.list)
          .put("offset", reminder.offset),
      )
    }
    // On disk before the receiver ends: Android may stop the process right after it.
    prefs(context).edit().putString(SCHEDULED, json.toString()).commit()
  }

  /** How long Snooze waits (Settings → Reminders). */
  fun snoozeMinutes(context: Context): Int = prefs(context).getInt(SNOOZE_MINUTES, 15)

  fun setSnoozeMinutes(context: Context, minutes: Int) {
    prefs(context).edit().putInt(SNOOZE_MINUTES, minutes.coerceIn(1, 24 * 60)).commit()
  }

  fun canScheduleExact(context: Context): Boolean {
    val alarms = context.getSystemService(AlarmManager::class.java)
    return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()
  }

  fun ensureChannel(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) != null) return
    val channel = NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_HIGH)
    channel.description = "A task's reminder, at its time"
    manager.createNotificationChannel(channel)
  }

  /** Names the reminder in an intent: Android tells two pending intents apart by it. */
  fun address(id: String): Uri = Uri.fromParts("flint-reminder", id, null)

  private fun fireIntent(context: Context, id: String): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, ReminderReceiver::class.java)
        .setAction(FIRE)
        .setData(address(id))
        .putExtra("id", id),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /** Sets the alarm; exact (also in Doze) when Android allows it, else as close as it will. */
  private fun arm(context: Context, reminder: Reminder) {
    val alarms = context.getSystemService(AlarmManager::class.java)
    val intent = fireIntent(context, reminder.id)
    val at = maxOf(reminder.at, System.currentTimeMillis() + 1000)
    if (canScheduleExact(context)) {
      alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
    } else {
      alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
    }
  }

  fun schedule(context: Context, reminder: Reminder) {
    val reminders = all(context)
    reminders[reminder.id] = reminder
    save(context, reminders)
    arm(context, reminder)
  }

  fun cancel(context: Context, id: String) {
    val reminders = all(context)
    reminders.remove(id)
    save(context, reminders)
    context.getSystemService(AlarmManager::class.java).cancel(fireIntent(context, id))
    context.getSystemService(NotificationManager::class.java).cancel(id, NOTIFICATION)
  }

  /**
   * After a reboot, an update or a clock change: every reminder armed again, at the same local time
   * when the phone is in another time zone now (15:00 stays 15:00).
   */
  fun rearmAll(context: Context) {
    val zone = TimeZone.getDefault()
    val reminders = all(context).mapValues { (_, reminder) ->
      val local = reminder.at + reminder.offset
      val offset = zone.getOffset(local - zone.getOffset(reminder.at)).toLong()
      reminder.copy(at = local - offset, offset = offset)
    }
    save(context, reminders)
    for (reminder in reminders.values) arm(context, reminder)
  }

  fun clear(context: Context, id: String) =
    context.getSystemService(NotificationManager::class.java).cancel(id, NOTIFICATION)

  /** The reminders whose notifications are showing. */
  fun shown(context: Context): List<String> =
    context.getSystemService(NotificationManager::class.java).activeNotifications
      .filter { it.id == NOTIFICATION }
      .mapNotNull { it.tag }

  /** It rang: no longer scheduled (a snooze schedules it again). */
  fun fired(context: Context, id: String): Reminder? {
    val reminders = all(context)
    val reminder = reminders.remove(id)
    save(context, reminders)
    return reminder
  }

  fun recordAction(context: Context, id: String, action: String, at: Long, until: Long = 0) {
    val list = JSONArray(prefs(context).getString(ACTIONS, "[]") ?: "[]")
    list.put(JSONObject().put("id", id).put("action", action).put("at", at).put("until", until))
    prefs(context).edit().putString(ACTIONS, list.toString()).commit()
  }

  /** What was done from notifications since Flint last asked; the list is emptied. */
  fun takeActions(context: Context): List<Map<String, Any>> {
    val list = JSONArray(prefs(context).getString(ACTIONS, "[]") ?: "[]")
    prefs(context).edit().putString(ACTIONS, "[]").commit()
    return (0 until list.length()).map { index ->
      val entry = list.getJSONObject(index)
      mapOf(
        "id" to entry.getString("id"),
        "action" to entry.getString("action"),
        "at" to entry.getLong("at").toDouble(),
        "until" to entry.optLong("until").toDouble(),
      )
    }
  }
}

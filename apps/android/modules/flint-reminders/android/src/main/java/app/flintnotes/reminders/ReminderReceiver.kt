package app.flintnotes.reminders

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat

/**
 * A reminder's alarm and its notification's buttons (MOB-08): the notification with Done, Snooze
 * 15 min and Later… at its time; Done and Snooze act at once, without opening Flint.
 */
class ReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.getStringExtra("id") ?: return
    when (intent.action) {
      Reminders.FIRE -> {
        val reminder = Reminders.fired(context, id) ?: return
        show(context, reminder)
      }
      Reminders.DONE -> {
        context.getSystemService(NotificationManager::class.java).cancel(id, Reminders.NOTIFICATION)
        Reminders.recordAction(context, id, "done", System.currentTimeMillis())
      }
      Reminders.SNOOZE -> {
        context.getSystemService(NotificationManager::class.java).cancel(id, Reminders.NOTIFICATION)
        val now = System.currentTimeMillis()
        val until = now + Reminders.snoozeMinutes(context) * 60_000L
        Reminders.schedule(
          context,
          Reminder(
            id,
            until,
            intent.getStringExtra("title") ?: "",
            intent.getStringExtra("text") ?: "",
            intent.getStringExtra("list") ?: "",
          ),
        )
        Reminders.recordAction(context, id, "snooze", now, until)
      }
    }
  }

  private fun button(context: Context, action: String, reminder: Reminder): PendingIntent =
    PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, ReminderReceiver::class.java)
        .setAction(action)
        .setData(Reminders.address(reminder.id))
        .putExtra("id", reminder.id)
        .putExtra("title", reminder.title)
        .putExtra("text", reminder.text)
        .putExtra("list", reminder.list),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /** Opens Flint at the task; with `later`, at its reminder's presets (REM-04). */
  private fun open(context: Context, reminder: Reminder, later: Boolean): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    // Its own action, so each notification's intent keeps its own task.
    launch.setAction((if (later) "app.flintnotes.LATER." else "app.flintnotes.OPEN.") + reminder.id)
    launch.putExtra("flintReminder", reminder.id)
    launch.putExtra("flintLater", later)
    return PendingIntent.getActivity(
      context,
      0,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun show(context: Context, reminder: Reminder) {
    Reminders.ensureChannel(context)
    val notification =
      NotificationCompat.Builder(context, Reminders.CHANNEL)
        .setSmallIcon(R.drawable.flint_reminder)
        .setContentTitle(reminder.title)
        .setContentText(reminder.text)
        .setSubText(reminder.list)
        .setWhen(reminder.at)
        .setCategory(NotificationCompat.CATEGORY_REMINDER)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setAutoCancel(true)
        .setContentIntent(open(context, reminder, false))
        .addAction(0, "Done", button(context, Reminders.DONE, reminder))
        .addAction(0, "Snooze ${Reminders.snoozeMinutes(context)} min", button(context, Reminders.SNOOZE, reminder))
        .addAction(0, "Later…", open(context, reminder, true))
        .build()
    context
      .getSystemService(NotificationManager::class.java)
      .notify(reminder.id, Reminders.NOTIFICATION, notification)
  }
}

/**
 * A reboot, an app update, a clock change or the exact-alarm permission given: the scheduled
 * reminders are armed again (one whose time passed meanwhile rings at once, REM-07).
 */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    Reminders.rearmAll(context)
  }
}

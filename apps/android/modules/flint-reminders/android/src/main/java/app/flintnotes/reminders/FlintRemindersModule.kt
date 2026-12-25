package app.flintnotes.reminders

import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Reminders for Flint's JavaScript (MOB-08, D-165): schedule, cancel, and what was done meanwhile. */
class FlintRemindersModule : Module() {
  /** The reminder whose notification opened Flint, until JavaScript takes it. */
  private var opened: Map<String, Any>? = null

  private fun remember(intent: Intent?) {
    val id = intent?.getStringExtra("flintReminder") ?: return
    opened = mapOf("id" to id, "later" to intent.getBooleanExtra("flintLater", false))
    // A notification's button, unlike a tap on it, leaves it showing.
    Reminders.clear(context, id)
    // Once only: the activity keeps its intent when it is created again.
    intent.removeExtra("flintReminder")
  }

  private val context
    get() = requireNotNull(appContext.reactContext) { "Flint isn't running" }

  override fun definition() = ModuleDefinition {
    Name("FlintReminders")

    Function("canScheduleExact") { Reminders.canScheduleExact(context) }

    /** Android's "Alarms & reminders" page for Flint, where exact alarms are allowed. */
    Function("openExactAlarmSettings") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val intent =
          Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
            .setData(Uri.parse("package:" + context.packageName))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
      }
    }

    Function("schedule") { id: String, at: Double, title: String, text: String, list: String ->
      Reminders.ensureChannel(context)
      Reminders.schedule(context, Reminder(id, at.toLong(), title, text, list))
    }

    Function("cancel") { id: String -> Reminders.cancel(context, id) }

    Function("scheduled") {
      Reminders.all(context).values.map {
        mapOf(
          "id" to it.id,
          "at" to it.at.toDouble(),
          "title" to it.title,
          "text" to it.text,
          "list" to it.list,
        )
      }
    }

    /** The reminders whose notifications are showing. */
    Function("shown") { Reminders.shown(context) }

    /** Takes a notification away; its alarm stays. */
    Function("clear") { id: String -> Reminders.clear(context, id) }

    Function("setSnoozeMinutes") { minutes: Int -> Reminders.setSnoozeMinutes(context, minutes) }

    Function("notificationsAllowed") {
      context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
    }

    /** Android's page of Flint's notifications. */
    Function("openNotificationSettings") {
      context.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    }

    Function("takeActions") { Reminders.takeActions(context) }

    /** The task of the notification that opened Flint, once. */
    Function("takeOpened") {
      remember(appContext.currentActivity?.intent)
      opened.also { opened = null }
    }

    OnNewIntent { remember(it) }
  }
}

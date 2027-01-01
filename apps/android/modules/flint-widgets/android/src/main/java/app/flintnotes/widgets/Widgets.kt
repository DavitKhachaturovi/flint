package app.flintnotes.widgets

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.net.Uri
import android.content.Intent
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StrikethroughSpan
import android.text.style.TypefaceSpan
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import org.json.JSONArray
import org.json.JSONObject

/** Everything about drawing the home screen's widgets (MOB-22, docs/05 §8, mockup 26). */
object Widgets {
  private const val PREFS = "flint-widgets"
  private val CLOCK = DateTimeFormatter.ofPattern("HH:mm")
  private val DATA = listOf(TodayWidget::class.java, ListWidget::class.java, DayWidget::class.java)
  private val ALL = DATA + listOf(WriteWidget::class.java, ButtonWidget::class.java)

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  // ── What they show: written by Flint, read here ──

  private fun file(context: Context) = File(context.filesDir, "widgets.json")

  /** Kept and drawn. On a full phone the old one goes: it may have texts that are hidden now. */
  @Synchronized
  fun show(context: Context, snapshot: String) {
    val next = File(context.filesDir, "widgets.json.tmp")
    val kept = runCatching { next.writeText(snapshot) }.isSuccess && next.renameTo(file(context))
    if (!kept) file(context).delete()
    drawAll(context, JSONObject(snapshot))
  }

  /** Null until Flint ran once. */
  fun snapshot(context: Context): JSONObject? =
    runCatching { JSONObject(file(context).readText()) }.getOrNull()

  // ── Which list a widget has ──

  fun choose(context: Context, widget: Int, list: String) {
    prefs(context).edit().putString("list-$widget", list).commit()
  }

  private fun chosen(context: Context, widget: Int): String? =
    prefs(context).getString("list-$widget", null)

  fun forget(context: Context, widgets: IntArray) {
    val edit = prefs(context).edit()
    widgets.forEach { edit.remove("list-$it") }
    edit.apply()
  }

  private fun ids(context: Context, kind: Class<*>): IntArray =
    AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, kind))

  /** The lists that have a widget. */
  fun placed(context: Context): List<String> =
    ids(context, ListWidget::class.java).toList().mapNotNull { chosen(context, it) }.distinct()

  /** One that shows tasks is there. */
  fun anyData(context: Context): Boolean = DATA.any { ids(context, it).isNotEmpty() }

  // ── Drawing ──

  // One drawing at a time: an older one must not come after a newer.
  @Synchronized
  fun drawAll(context: Context, snapshot: JSONObject? = snapshot(context)) {
    val ticks = Outbox.ticks(context)
    for (kind in ALL) for (id in ids(context, kind)) draw(context, kind, id, snapshot, ticks)
    wakeForNext(context, snapshot)
  }

  @Synchronized
  fun draw(
    context: Context,
    kind: Class<*>,
    id: Int,
    snapshot: JSONObject? = snapshot(context),
    ticks: Map<String, Boolean> = Outbox.ticks(context),
  ) {
    val views =
      when (kind) {
        TodayWidget::class.java -> today(context, snapshot, ticks)
        ListWidget::class.java -> list(context, id, snapshot, ticks)
        DayWidget::class.java -> day(context, snapshot, ticks)
        WriteWidget::class.java -> write(context, id)
        else -> button(context)
      }
    AppWidgetManager.getInstance(context).updateAppWidget(id, views)
  }

  private fun button(context: Context) =
    RemoteViews(context.packageName, R.layout.flint_button_widget).apply {
      setContentDescription(android.R.id.background, "New task in Flint")
      setOnClickPendingIntent(
        android.R.id.background,
        Links.pending(context, "write", Links.write(context)),
      )
    }

  /** The write bar that is the window now (`QuickActivity`); 0: none, also after Flint was stopped. */
  @Volatile private var away = 0

  val isBarAway
    get() = away != 0

  /** Its place stays empty meanwhile, whatever else draws the widgets. */
  fun hideBar(context: Context, widget: Int, hidden: Boolean, seen: Uri? = null) =
    hidingBar(context, widget, hidden, seen)()

  /** The same, made ready: to be sent in the moment it is run. */
  @Synchronized
  fun hidingBar(context: Context, widget: Int, hidden: Boolean, seen: Uri? = null): () -> Unit {
    away = if (hidden) widget else 0
    val views = write(context, widget, seen)
    return { AppWidgetManager.getInstance(context).updateAppWidget(widget, views) }
  }

  /** One UI draws every widget smaller than it lets it think it is, and has a word for how much. */
  fun drawnAt(context: Context, widget: Int): Float {
    val options = AppWidgetManager.getInstance(context).getAppWidgetOptions(widget)
    @Suppress("DEPRECATION") val ratio = (options.get("hsResizeRatio") as? Number)?.toFloat()
    return ratio?.takeIf { it in 0.3f..1.5f } ?: 1f
  }

  private fun write(context: Context, widget: Int, seen: Uri? = null): RemoteViews {
    val hidden = widget == away
    fun bar(all: Boolean) =
      RemoteViews(context.packageName, R.layout.flint_write_widget).apply {
        setViewVisibility(R.id.flint_bar, if (hidden) View.INVISIBLE else View.VISIBLE)
        if (seen != null) setImageViewUri(R.id.flint_seen, seen)
        setContentDescription(R.id.flint_bar, "Write a task")
        setOnClickPendingIntent(
          R.id.flint_bar,
          Links.placed(context, "bar-$widget", Links.write(context, bar = widget)),
        )
        setOnClickPendingIntent(
          R.id.flint_note,
          Links.placed(context, "bar-note-$widget", Links.write(context, note = true, bar = widget)),
        )
        setOnClickPendingIntent(
          R.id.flint_photo,
          Links.pending(context, "photo", Links.open(context, "photo")),
        )
        val shown = if (all) View.VISIBLE else View.GONE
        setViewVisibility(R.id.flint_note, shown)
        setViewVisibility(R.id.flint_photo, shown)
      }
    return RemoteViews(mapOf(SizeF(110f, 40f) to bar(false), SizeF(260f, 40f) to bar(true)))
  }

  private fun frame(context: Context) =
    RemoteViews(context.packageName, R.layout.flint_list_widget)

  private fun RemoteViews.title(context: Context, name: String, more: String = "") {
    val text = SpannableStringBuilder(name)
    if (more != "") {
      text.append("  $more")
      val muted = ForegroundColorSpan(context.getColor(R.color.flint_muted))
      for (span in listOf(muted, TypefaceSpan("sans-serif"), RelativeSizeSpan(0.88f)))
        text.setSpan(span, name.length, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    setTextViewText(R.id.flint_title, text)
  }

  private fun RemoteViews.letter(letter: String, space: String) {
    setViewVisibility(R.id.flint_letter, if (letter == "") View.GONE else View.VISIBLE)
    setTextViewText(R.id.flint_letter, letter)
    setContentDescription(R.id.flint_letter, space)
  }

  /** A sentence in place of the rows. */
  private fun RemoteViews.message(title: String, text: String, tap: PendingIntent) {
    setViewVisibility(R.id.flint_rows, View.GONE)
    setViewVisibility(R.id.flint_message, View.VISIBLE)
    setTextViewText(R.id.flint_message_title, title)
    setViewVisibility(R.id.flint_message_title, if (title == "") View.GONE else View.VISIBLE)
    setTextViewText(R.id.flint_message_text, text)
    setViewVisibility(R.id.flint_message_text, if (text == "") View.GONE else View.VISIBLE)
    setOnClickPendingIntent(R.id.flint_message, tap)
  }

  private fun RemoteViews.rows(context: Context, rows: List<RemoteViews>) {
    setViewVisibility(R.id.flint_rows, View.VISIBLE)
    setViewVisibility(R.id.flint_message, View.GONE)
    val items = RemoteViews.RemoteCollectionItems.Builder().setHasStableIds(false).setViewTypeCount(3)
    rows.forEachIndexed { index, row -> items.addItem(index.toLong(), row) }
    setRemoteAdapter(R.id.flint_rows, items.build())
    // Mutable: each row fills in what it is.
    setPendingIntentTemplate(
      R.id.flint_rows,
      PendingIntent.getActivity(
        context,
        1,
        Intent(context, TapActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
      ),
    )
  }

  private fun notYet(context: Context) =
    frame(context).apply {
      title(context, "Flint")
      setViewVisibility(R.id.flint_add, View.GONE)
      letter("", "")
      val open = Links.pending(context, "open-today", Links.open(context, "today"))
      message("Open Flint once", "Then your tasks show here.", open)
    }

  private fun all(array: JSONArray?): List<JSONObject> =
    if (array == null) emptyList() else (0 until array.length()).map(array::getJSONObject)

  private fun taskRow(
    context: Context,
    task: JSONObject,
    ticked: Boolean,
    first: Boolean,
  ): RemoteViews {
    val key = task.getString("key")
    val row = RemoteViews(context.packageName, R.layout.flint_task_row)
    row.setTextViewText(R.id.flint_name, struck(context, task.getString("title"), ticked))
    val priority = if (ticked) "" else task.optString("priority")
    for ((name, view) in STRIPES)
      row.setViewVisibility(view, if (priority == name) View.VISIBLE else View.GONE)
    row.setCompoundButtonChecked(R.id.flint_check, ticked)
    row.setBoolean(R.id.flint_check, "setEnabled", key != "")
    row.setContentDescription(R.id.flint_check, "Done: " + task.getString("title"))
    if (key != "")
      row.setOnCheckedChangeResponse(
        R.id.flint_check,
        RemoteViews.RemoteResponse.fromFillInIntent(
          Intent().putExtra("do", "tick").putExtra("id", key),
        ),
      )
    row.setOnClickFillInIntent(R.id.flint_row, opens(task))
    val list = task.getString("list")
    val reminder = task.getString("reminder")
    row.letter(task.getString("letter"), task.getString("space"))
    row.setTextViewText(R.id.flint_list, if (list != "" && reminder != "") "$list  ·  " else list)
    row.setTextViewText(R.id.flint_time, reminder)
    row.setViewVisibility(R.id.flint_bell, if (reminder == "") View.GONE else View.VISIBLE)
    val meta = list != "" || reminder != ""
    row.setViewVisibility(R.id.flint_meta, if (meta) View.VISIBLE else View.GONE)
    row.setViewVisibility(R.id.flint_line, if (first) View.INVISIBLE else View.VISIBLE)
    return row
  }

  private val STRIPES =
    mapOf("high" to R.id.flint_high, "medium" to R.id.flint_medium, "low" to R.id.flint_low)

  /** The task; one without an ID can't be named, so its list. */
  private fun opens(task: JSONObject): Intent {
    val key = task.getString("key")
    return Intent()
      .putExtra("do", "open")
      .putExtra("what", if (key == "") "list" else "task")
      .putExtra("id", if (key == "") task.getString("listId") else key)
  }

  private fun struck(context: Context, title: String, done: Boolean): CharSequence {
    if (!done) return title
    val text = SpannableStringBuilder(title)
    val faint = ForegroundColorSpan(context.getColor(R.color.flint_faint))
    for (span in listOf(StrikethroughSpan(), faint))
      text.setSpan(span, 0, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return text
  }

  private fun taskRows(context: Context, tasks: List<JSONObject>, ticks: Map<String, Boolean>) =
    tasks.mapIndexed { index, task ->
      taskRow(context, task, ticks[task.getString("key")] == true, index == 0)
    }

  private fun ticked(tasks: List<JSONObject>, ticks: Map<String, Boolean>): Int =
    tasks.count { ticks[it.getString("key")] == true }

  private fun hidden(snapshot: JSONObject): Boolean = snapshot.optBoolean("hidden")

  private fun today(context: Context, snapshot: JSONObject?, ticks: Map<String, Boolean>): RemoteViews {
    if (snapshot == null) return notYet(context)
    val views = frame(context)
    val today = snapshot.getJSONObject("today")
    val tasks = all(today.getJSONArray("rows"))
    val left = today.getInt("open") - ticked(tasks, ticks)
    val open = Links.pending(context, "open-today", Links.open(context, "today"))
    views.letter("", "")
    views.title(context, "Today", if (left > 0) "$left left" else "")
    views.setOnClickPendingIntent(R.id.flint_head, open)
    views.setOnClickPendingIntent(
      R.id.flint_add,
      Links.pending(context, "write-today", Links.write(context, name = "Today", pinned = true)),
    )
    if (hidden(snapshot)) views.message("", "Text is hidden. Tap to open Flint.", open)
    else if (tasks.isEmpty()) {
      val done = today.optInt("done") > 0
      views.message(
        if (done) "All done for today" else "Nothing pinned for today",
        if (done) "" else "+ adds a task here.",
        open,
      )
    }
    else views.rows(context, taskRows(context, tasks, ticks))
    return views
  }

  private fun list(
    context: Context,
    widget: Int,
    snapshot: JSONObject?,
    ticks: Map<String, Boolean>,
  ): RemoteViews {
    if (snapshot == null) return notYet(context)
    val views = frame(context)
    val id = chosen(context, widget)
    val list = all(snapshot.getJSONArray("choices")).find { it.getString("id") == id }
    if (id == null || list == null) {
      views.letter("", "")
      views.title(context, "Flint")
      views.setViewVisibility(R.id.flint_add, View.GONE)
      val again =
        Intent(context, ChooseListActivity::class.java)
          .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      views.message(
        "Choose a list",
        if (id == null) "" else "The one here is no longer on this phone.",
        Links.pending(context, "choose-$widget", again),
      )
      return views
    }
    val name = list.getString("name")
    val rows = snapshot.getJSONObject("lists").optJSONArray(id)
    val tasks = all(rows)
    val left = list.getInt("open") - ticked(tasks, ticks)
    val open = Links.pending(context, "open-$id", Links.open(context, "list", id))
    views.letter(list.getString("letter"), list.getString("space"))
    views.title(context, name, if (left > 0) "$left" else "")
    views.setOnClickPendingIntent(R.id.flint_head, open)
    views.setOnClickPendingIntent(
      R.id.flint_add,
      Links.pending(context, "write-$id", Links.write(context, list = id, name = name)),
    )
    if (hidden(snapshot)) views.message("", "Text is hidden. Tap to open Flint.", open)
    // (Just chosen: Flint is fetching its tasks.)
    else if (rows == null) views.message("", "One moment…", open)
    else if (tasks.isEmpty()) views.message("Nothing left here", "+ adds a task.", open)
    else views.rows(context, taskRows(context, tasks, ticks))
    return views
  }

  /** Null: a day Flint hasn't looked at yet. */
  private fun reminders(snapshot: JSONObject, day: LocalDate): List<JSONObject>? =
    snapshot.getJSONObject("days").optJSONArray(day.toString())?.let(::all)

  private fun day(context: Context, snapshot: JSONObject?, ticks: Map<String, Boolean>): RemoteViews {
    if (snapshot == null) return notYet(context)
    val views = frame(context)
    val zone = ZoneId.systemDefault()
    val now = System.currentTimeMillis()
    val reminders = reminders(snapshot, LocalDate.now(zone))
    val done = { task: JSONObject ->
      task.getBoolean("done") || ticks[task.getString("key")] == true
    }
    val open = Links.pending(context, "open-today", Links.open(context, "today"))
    // Its times say what it is: no header (mockup 26).
    views.setViewVisibility(R.id.flint_head, View.GONE)
    val edge = (10 * context.resources.displayMetrics.density).toInt()
    views.setViewPadding(R.id.flint_rows, 0, edge, 0, edge)
    views.setViewPadding(R.id.flint_message, 2 * edge, 2 * edge, 2 * edge, 2 * edge)
    if (hidden(snapshot)) {
      views.message("", "Text is hidden. Tap to open Flint.", open)
      return views
    }
    if (reminders.isNullOrEmpty()) {
      if (reminders == null) views.message("", "Tap to see today’s reminders.", open)
      else views.message("No reminders today", "", open)
      return views
    }
    val passed = reminders.count { it.getLong("at") <= now }
    val rows = reminders.mapTo(mutableListOf()) { task ->
      val over = task.getLong("at") <= now || done(task)
      RemoteViews(context.packageName, R.layout.flint_day_row).apply {
        val at = Instant.ofEpochMilli(task.getLong("at")).atZone(zone)
        setTextViewText(R.id.flint_time, CLOCK.format(at))
        setTextViewText(R.id.flint_name, struck(context, task.getString("title"), done(task)))
        setImageViewResource(
          R.id.flint_dot,
          if (over) R.drawable.flint_dot_off else R.drawable.flint_dot_on,
        )
        // Passed and not done stays readable: it still waits.
        val color = if (over) R.color.flint_secondary else R.color.flint_body
        setTextColor(R.id.flint_name, context.getColor(color))
        letter(task.getString("letter"), task.getString("space"))
        setOnClickFillInIntent(R.id.flint_row, opens(task))
      }
    }
    rows.add(passed, RemoteViews(context.packageName, R.layout.flint_now_row))
    views.rows(context, rows)
    // Where now is, with the one before it.
    if (passed > 1) views.setScrollPosition(R.id.flint_rows, passed - 1)
    return views
  }

  // ── When they change by themselves ──

  /**
   * At the next reminder's time and at midnight, drawn again from what is here. It never wakes the
   * phone: asleep, nobody looks, and it is done as the screen comes on.
   */
  private fun wakeForNext(context: Context, snapshot: JSONObject?) {
    val alarms = context.getSystemService(AlarmManager::class.java)
    val intent =
      PendingIntent.getBroadcast(
        context,
        0,
        Intent(context, ClockReceiver::class.java).setAction(ClockReceiver.NEXT),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    if (snapshot == null || !anyData(context)) {
      alarms.cancel(intent)
      return
    }
    val today = LocalDate.now()
    val now = System.currentTimeMillis()
    val midnight = today.plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
    val next =
      if (ids(context, DayWidget::class.java).isEmpty()) null
      else reminders(snapshot, today)?.map { it.getLong("at") }?.filter { it > now }?.minOrNull()
    val at = minOf(next ?: midnight, midnight) + 500
    // (Without the permission reminders have, Android takes up to ten minutes.)
    if (alarms.canScheduleExactAlarms()) alarms.setExact(AlarmManager.RTC, at, intent)
    else alarms.setWindow(AlarmManager.RTC, at, 10 * 60_000L, intent)
  }
}

/** One kind of widget; Android calls it when one is added, resized or taken away. */
abstract class FlintWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
    Widgets.drawAll(context)

  override fun onEnabled(context: Context) = FlintRun.now(context)

  override fun onDeleted(context: Context, ids: IntArray) {
    Widgets.forget(context, ids)
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    manager: AppWidgetManager,
    id: Int,
    options: Bundle,
  ) = Widgets.draw(context, javaClass, id)
}

class TodayWidget : FlintWidget()

class ListWidget : FlintWidget()

class DayWidget : FlintWidget()

/** These two only open the small window: nothing to fetch. */
class WriteWidget : FlintWidget() {
  override fun onEnabled(context: Context) = Unit
}

class ButtonWidget : FlintWidget() {
  override fun onEnabled(context: Context) = Unit
}

class ClockReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) Quick.keepEntry(context)
    val day = LocalDate.now().toString()
    val snapshot = Widgets.snapshot(context)
    Widgets.drawAll(context)
    // A day Flint hasn't looked at yet: what is pinned, overdue or done is counted anew.
    val prefs = context.getSharedPreferences("flint-widgets", Context.MODE_PRIVATE)
    if (snapshot == null || !Widgets.anyData(context)) return
    // In another time zone, or after the clock was set, every time in it is another.
    if (intent.action == NEXT && prefs.getString("day", "") == day) return
    prefs.edit().putString("day", day).apply()
    FlintRun.now(context)
  }

  companion object {
    const val NEXT = "app.flintnotes.widgets.NEXT"
  }
}

package app.flintnotes.widgets

import android.content.Context
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * What was ticked or written on the home screen, kept until Flint's JavaScript has saved it
 * (`src/workspace/outbox.ts`): the only way from here to the lists. On disk before anything is said
 * to be saved, so nothing is lost when Android stops the process.
 */
object Outbox {
  private const val PREFS = "flint-widgets"
  private const val WAITING = "outbox"

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun entries(context: Context): List<JSONObject> {
    val all = JSONArray(prefs(context).getString(WAITING, "[]") ?: "[]")
    return (0 until all.length()).map(all::getJSONObject)
  }

  /** False, and everything as before, when the disk is full: Android itself keeps it in memory then. */
  private fun save(context: Context, entries: List<JSONObject>): Boolean {
    val before = prefs(context).getString(WAITING, "[]")
    if (prefs(context).edit().putString(WAITING, JSONArray(entries).toString()).commit()) return true
    prefs(context).edit().putString(WAITING, before).commit()
    return false
  }

  private fun entry(kind: String): JSONObject =
    JSONObject()
      .put("entry", UUID.randomUUID().toString())
      .put("at", System.currentTimeMillis())
      .put("begun", JSONObject.NULL)
      .put("kind", kind)

  /** All that waits, oldest first, as JSON. */
  @Synchronized
  fun waiting(context: Context): String = JSONArray(entries(context)).toString()

  @Synchronized fun isEmpty(context: Context): Boolean = entries(context).isEmpty()

  /** A tick, or one tapped off again: the two together are nothing at all, unless one is being saved. */
  @Synchronized
  fun tick(context: Context, key: String, done: Boolean) {
    val before = entries(context)
    val same = before.lastOrNull { it.getString("kind") == "done" && it.getString("key") == key }
    if (same != null && same.getBoolean("done") == done) return
    save(
      context,
      if (same != null && same.isNull("begun")) before - same
      else before + entry("done").put("key", key).put("done", done),
    )
  }

  /** False: it couldn't be kept, so the text must stay where it was written. */
  @Synchronized
  fun write(
    context: Context,
    text: String,
    note: Boolean,
    list: String,
    pinned: Boolean,
    picked: String,
    pickedAs: String,
  ): Boolean =
    save(
      context,
      entries(context) +
        if (note) entry("note").put("text", text)
        else
          entry("task")
            .put("text", text)
            .put("list", list)
            .put("pinned", pinned)
            .put("picked", picked)
            .put("pickedAs", pickedAs),
    )

  @Synchronized
  fun begin(context: Context, entry: String, id: String): Boolean {
    val all = entries(context)
    val mine = all.find { it.getString("entry") == entry } ?: return false
    mine.put("begun", id)
    if (!save(context, all)) throw IllegalStateException("the queue can't be written")
    return true
  }

  /** Whether it was a tick on something the widgets still show. */
  @Synchronized
  fun finish(context: Context, entry: String): Boolean {
    val (mine, rest) = entries(context).partition { it.getString("entry") == entry }
    save(context, rest)
    val key = mine.firstOrNull { it.getString("kind") == "done" }?.getString("key") ?: return false
    return Widgets.snapshot(context).toString().contains(JSONObject.quote(key))
  }

  /** The ticks that aren't saved yet, the last one of each task: the widgets show them already. */
  @Synchronized
  fun ticks(context: Context): Map<String, Boolean> =
    entries(context)
      .filter { it.getString("kind") == "done" }
      .associate { it.getString("key") to it.getBoolean("done") }
}

package app.flintnotes.widgets

import android.app.Activity
import android.os.Bundle
import android.widget.RemoteViews

/**
 * A tap on a row of a widget. It has no window and is gone at once: Android gives a scrolling
 * widget's rows one intent only, and starting an activity is the one thing it may always do.
 */
class TapActivity : Activity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val id = intent.getStringExtra("id") ?: ""
    when (intent.getStringExtra("do")) {
      "tick" -> {
        Outbox.tick(this, id, intent.getBooleanExtra(RemoteViews.EXTRA_CHECKED, true))
        Widgets.drawAll(this)
        FlintRun.soon(this)
      }
      "open" -> startActivity(Links.open(this, intent.getStringExtra("what") ?: "today", id))
    }
    finish()
  }
}

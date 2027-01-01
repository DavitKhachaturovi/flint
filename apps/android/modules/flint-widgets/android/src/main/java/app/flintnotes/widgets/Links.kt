package app.flintnotes.widgets

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri

/** The ways from the home screen into Flint. */
object Links {
  /** Read by `modules/flint-system` (`takeLaunch`). */
  private const val OPEN = "app.flintnotes.OPEN"

  /** Flint itself, at `what`: `today`, `list`, `task`, or `photo` for the camera. */
  fun open(context: Context, what: String, id: String = ""): Intent =
    (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent())
      .setAction(OPEN)
      .setData(null)
      .putExtra("what", what)
      .putExtra("id", id)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

  /** The small window; `list`: the widget's, with its name to show. */
  fun write(
    context: Context,
    note: Boolean = false,
    list: String = "",
    name: String = "",
    pinned: Boolean = false,
    bar: Int = 0,
  ): Intent =
    Intent(context, QuickActivity::class.java)
      .setAction(Intent.ACTION_VIEW)
      .putExtra("note", note)
      .putExtra("list", list)
      .putExtra("name", name)
      .putExtra("pinned", pinned)
      // The write bar it grows out of, and what of it was tapped.
      .putExtra("bar", bar)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

  /** `name` tells one button's intent from another's: Android compares them without their extras. */
  fun pending(context: Context, name: String, intent: Intent): PendingIntent =
    PendingIntent.getActivity(
      context,
      0,
      intent.setIdentifier(name),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  /** One Android fills in where on the screen it was tapped (`sourceBounds`): only for that mutable. */
  fun placed(context: Context, name: String, intent: Intent): PendingIntent =
    PendingIntent.getActivity(
      context,
      0,
      intent.setIdentifier(name),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
    )
}

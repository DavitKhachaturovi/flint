package app.flintnotes.widgets

import android.app.StatusBarManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.os.Build
import android.provider.Settings
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.core.content.edit
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat

/** The ways to the small window besides the widgets (MOB-23): Settings → Quick capture. */
object Quick {
  private const val LOCKED = "write-locked"
  private const val LISTED = "listed"
  private const val TILE = "tile"

  private fun prefs(context: Context) =
    context.getSharedPreferences("flint-widgets", Context.MODE_PRIVATE)

  fun mayWriteLocked(context: Context): Boolean = prefs(context).getBoolean(LOCKED, true)

  fun setMayWriteLocked(context: Context, on: Boolean) =
    prefs(context).edit(commit = true) { putBoolean(LOCKED, on) }

  private fun entry(context: Context) =
    ComponentName(context.packageName, "app.flintnotes.widgets.QuickNote")

  /** "Flint quick note" is among the phone's apps, for its button to be set to. */
  fun isListed(context: Context): Boolean = prefs(context).getBoolean(LISTED, false)

  fun setListed(context: Context, on: Boolean) {
    prefs(context).edit(commit = true) { putBoolean(LISTED, on) }
    keepEntry(context)
  }

  /**
   * As it was chosen: at Flint's start and after an update, since the entry is there until Flint hides
   * it. Shown, it is as the manifest has it, which is what Samsung's lists look at.
   */
  fun keepEntry(context: Context) {
    val packages = context.packageManager
    val wanted =
      if (isListed(context)) PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
      else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
    val now = packages.getComponentEnabledSetting(entry(context))
    // (Switched on by the first builds, before there was this choice.)
    if (now == PackageManager.COMPONENT_ENABLED_STATE_ENABLED && !prefs(context).contains(LISTED))
      return setListed(context, true)
    if (now != wanted)
      packages.setComponentEnabledSetting(entry(context), wanted, PackageManager.DONT_KILL_APP)
  }

  /** The page where the button is set, over whatever Settings had open; Samsung's own, if it has one. */
  fun openButtonSettings(context: Context) {
    val pages =
      listOf(
        "com.samsung.android.intent.action.SIDE_KEY_DOUBLE_PRESS_SETTINGS",
        "com.samsung.android.intent.action.SIDE_KEY_SETTINGS",
        Settings.ACTION_SETTINGS,
      )
    for (page in pages) {
      val opened = runCatching {
        context.startActivity(
          Intent(page).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
        )
      }
      if (opened.isSuccess) return
    }
  }

  // ── The tile ──

  fun hasTile(context: Context): Boolean = prefs(context).getBoolean(TILE, false)

  fun setTile(context: Context, there: Boolean) =
    prefs(context).edit(commit = true) { putBoolean(TILE, there) }

  fun hasBar(context: Context): Boolean =
    AppWidgetManager.getInstance(context)
      .getAppWidgetIds(ComponentName(context, WriteWidget::class.java))
      .isNotEmpty()

  /** Android asks for a tile from Android 13 on; before, it is dragged in by hand. */
  fun addTile(context: Context, answer: (Boolean) -> Unit) {
    if (Build.VERSION.SDK_INT < 33) return answer(false)
    context
      .getSystemService(StatusBarManager::class.java)
      .requestAddTileService(
        ComponentName(context, QuickTile::class.java),
        context.getString(R.string.flint_quick_name),
        Icon.createWithResource(context, R.drawable.flint_mark),
        context.mainExecutor,
      ) {
        val added = StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED
        val there = StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED
        val refused = StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED
        if (it == added || it == there) setTile(context, true)
        answer(it == added || it == there || it == refused)
      }
  }

  /** Has the home screen ask where the write bar goes; false when it can't. */
  fun addBar(context: Context): Boolean {
    val widgets = AppWidgetManager.getInstance(context)
    return widgets.isRequestPinAppWidgetSupported &&
      widgets.requestPinAppWidget(ComponentName(context, WriteWidget::class.java), null, null)
  }

  /** Holding Flint's icon (MOB-02): both open the small window. */
  fun setShortcuts(context: Context) {
    val main = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component
    fun shortcut(id: String, label: String, icon: Int, note: Boolean) =
      ShortcutInfoCompat.Builder(context, id)
        .setShortLabel(label)
        .setIcon(IconCompat.createWithResource(context, icon))
        .setIntent(Links.write(context, note))
        .apply { if (main != null) setActivity(main) }
        .build()
    ShortcutManagerCompat.setDynamicShortcuts(
      context,
      listOf(
        shortcut("new-task", "New task", R.drawable.flint_shortcut_task, false),
        shortcut("quick-note", "Quick note", R.drawable.flint_shortcut_note, true),
      ),
    )
  }
}

/** The tile in the panel that is swiped down from the top. */
class QuickTile : TileService() {
  override fun onTileAdded() = Quick.setTile(this, true)

  override fun onTileRemoved() = Quick.setTile(this, false)

  override fun onStartListening() {
    Quick.setTile(this, true)
    qsTile?.apply {
      state = Tile.STATE_INACTIVE
      label = getString(R.string.flint_quick_name)
      updateTile()
    }
  }

  override fun onClick() {
    val intent = Links.write(this)
    if (Build.VERSION.SDK_INT >= 34)
      startActivityAndCollapse(Links.pending(this, "tile", intent))
    else
      @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated")
      startActivityAndCollapse(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }
}

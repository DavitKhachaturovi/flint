package app.flintnotes.widgets

import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The home screen for Flint's JavaScript (MOB-22, MOB-23): what to show, and what was done there. */
class FlintWidgetsModule : Module() {
  private val context
    get() = requireNotNull(appContext.reactContext) { "Flint isn't running" }

  override fun definition() = ModuleDefinition {
    Name("FlintWidgets")

    Events("onQuick")

    OnCreate {
      QuickReader.attach { ask -> sendEvent("onQuick", mapOf("ask" to ask)) }
      runCatching { Quick.setShortcuts(context) }
      runCatching { Quick.keepEntry(context) }
    }

    OnDestroy { QuickReader.attach(null) }

    Function("quickReady") { QuickReader.ready() }

    Function("quickAnswer") { reading: String -> QuickReader.answer(reading) }

    /** The lists that have a widget. */
    Function("placed") { Widgets.placed(context) }

    Function("show") { snapshot: String -> Widgets.show(context, snapshot) }

    Function("waiting") { Outbox.waiting(context) }

    Function("begin") { entry: String, id: String -> Outbox.begin(context, entry, id) }

    Function("finish") { entry: String ->
      // (A tick that couldn't be saved: its row is as before.)
      if (Outbox.finish(context, entry)) Widgets.drawAll(context)
    }

    // ── Settings → Quick capture ──

    Constant("quickName") { context.getString(R.string.flint_quick_name) }
    Constant("samsung") { Build.MANUFACTURER.equals("samsung", ignoreCase = true) }

    Function("mayWriteLocked") { Quick.mayWriteLocked(context) }

    Function("setMayWriteLocked") { on: Boolean -> Quick.setMayWriteLocked(context, on) }

    Function("isListed") { Quick.isListed(context) }

    Function("setListed") { on: Boolean -> Quick.setListed(context, on) }

    /** False when Android can't ask for it: then it is dragged in by hand. */
    AsyncFunction("addTile") { promise: Promise -> Quick.addTile(context, promise::resolve) }

    Function("addBar") { Quick.addBar(context) }

    Function("hasTile") { Quick.hasTile(context) }

    Function("hasBar") { Quick.hasBar(context) }

    Function("openButtonSettings") { Quick.openButtonSettings(context) }
  }
}

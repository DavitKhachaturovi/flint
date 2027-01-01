package app.flintnotes.widgets

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Between the small window and Flint's JavaScript, which alone can read shorthand (MOB-23): the
 * window opens at once, and Flint starts behind it. Without an answer it works all the same, only
 * without its chips.
 */
object QuickReader {
  interface Window {
    /** Flint listens now. */
    fun onReader()

    fun onReading(reading: JSONObject)
  }

  /** As in `src/widgets.ts`. */
  private const val TASK = "flint-quick"
  /** Nobody writes that long; then it only loses its chips. */
  private const val LONGEST = 20 * 60_000L

  private val main = Handler(Looper.getMainLooper())
  private var window: Window? = null
  private var flint: ((String) -> Unit)? = null
  private var listening = false
  private var starting: Job? = null

  /** The module, for as long as the JavaScript runs. */
  fun attach(send: ((String) -> Unit)?) {
    main.post {
      flint = send
      listening = false
    }
  }

  fun open(context: Context, scope: CoroutineScope, window: Window) {
    this.window = window
    val host = (context.applicationContext as? ReactApplication)?.reactHost ?: return
    starting = scope.launch {
      val react = FlintRun.ready(host)
      val config = HeadlessJsTaskConfig(TASK, Arguments.createMap(), LONGEST, true)
      runCatching { HeadlessJsTaskContext.getInstance(react).startTask(config) }
    }
  }

  fun close(window: Window) {
    if (this.window !== window) return
    this.window = null
    starting?.cancel()
    if (listening) flint?.invoke("")
    listening = false
  }

  fun ask(ask: JSONObject) {
    if (listening) flint?.invoke(ask.toString())
  }

  fun ready() {
    main.post {
      val open = window
      // (It closed while Flint was starting.)
      if (open == null) flint?.invoke("")
      else {
        listening = true
        open.onReader()
      }
    }
  }

  fun answer(reading: String) {
    main.post { window?.onReading(JSONObject(reading)) }
  }
}

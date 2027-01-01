package app.flintnotes.widgets

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.work.BackoffPolicy
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Runs Flint's JavaScript with no screen, for what waits in the queue and to bring the widgets up to
 * date (docs/05 §8). There is one JavaScript in the process: open or not, it is the same Flint, and
 * the only writer of the files.
 */
class FlintRun(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
  override suspend fun doWork(): Result {
    // (Twice: the background sync, ending, may take the JavaScript with it.)
    val done = withTimeoutOrNull(LONGEST) { run() || run { delay(1_000); run() } } ?: false
    if (done && Outbox.isEmpty(applicationContext)) return Result.success()
    // What is left is tried again when Flint opens, too.
    return if (runAttemptCount < 4) Result.retry() else Result.success()
  }

  private suspend fun run(): Boolean = withContext(Dispatchers.Main) {
    val host = (applicationContext as? ReactApplication)?.reactHost ?: return@withContext false
    val react = ready(host)
    val tasks = HeadlessJsTaskContext.getInstance(react)
    val ended = CompletableDeferred<Boolean>()
    var mine = -1
    val listener =
      object : HeadlessJsTaskEventListener {
        override fun onHeadlessJsTaskStart(taskId: Int) = Unit

        override fun onHeadlessJsTaskFinish(taskId: Int) {
          if (taskId == mine) ended.complete(true)
        }
      }
    val gone: () -> Unit = { ended.complete(false) }
    tasks.addTaskEventListener(listener)
    host.addBeforeDestroyListener(gone)
    try {
      mine = tasks.startTask(HeadlessJsTaskConfig(TASK, Arguments.createMap(), LONGEST, true))
      ended.await()
    } finally {
      tasks.removeTaskEventListener(listener)
      host.removeBeforeDestroyListener(gone)
    }
  }

  companion object {
    /** Ready to be called; it may be starting already, for Expo's background sync or the screen. */
    suspend fun ready(host: ReactHost): ReactContext {
      host.start()
      while (true) {
        host.currentReactContext?.takeIf { it.hasActiveReactInstance() }?.let { return it }
        delay(50)
      }
    }

    /** As in `src/widgets.ts`. */
    private const val TASK = "flint-home-screen"
    private const val LONGEST = 80_000L
    private const val NOW = "flint-home-screen"
    private const val LATER = "flint-home-screen-later"
    /** How long a tick can be taken back before it is written. */
    private const val SECOND_THOUGHTS = 5_000L

    private val main = Handler(Looper.getMainLooper())
    private var waiting: Runnable? = null

    /** At once, also while the phone saves battery. */
    fun now(context: Context) {
      val work =
        OneTimeWorkRequestBuilder<FlintRun>()
          .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
          .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
          .build()
      // (One that is under way goes on in JavaScript; this one then finds what it left.)
      WorkManager.getInstance(context).enqueueUniqueWork(NOW, ExistingWorkPolicy.REPLACE, work)
    }

    /** After a tick: a moment later, counted from the last one. */
    fun soon(context: Context) {
      val app = context.applicationContext
      waiting?.let(main::removeCallbacks)
      val go = Runnable {
        waiting = null
        now(app)
      }
      waiting = go
      main.postDelayed(go, SECOND_THOUGHTS)
      // Should Android stop the process before that.
      val later =
        OneTimeWorkRequestBuilder<FlintRun>().setInitialDelay(30, TimeUnit.SECONDS).build()
      WorkManager.getInstance(app).enqueueUniqueWork(LATER, ExistingWorkPolicy.REPLACE, later)
    }
  }
}

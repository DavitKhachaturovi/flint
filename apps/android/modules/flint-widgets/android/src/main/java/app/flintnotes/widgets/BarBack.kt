package app.flintnotes.widgets

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The write bar is hidden while it is the window. Should Android stop Flint just then, this brings it
 * back: a bar that is gone for good would be worse than no movement at all.
 */
class BarBack(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    // (The window is still open: it is looked at again later.)
    if (Widgets.isBarAway) return Result.retry()
    Widgets.drawAll(applicationContext)
    return Result.success()
  }

  companion object {
    private const val NAME = "flint-bar-back"

    /** Beside the window, which must not wait for it; one after another, as they were asked for. */
    private val line = Executors.newSingleThreadExecutor()

    fun expect(context: Context) {
      val app = context.applicationContext
      line.execute {
        val back =
          OneTimeWorkRequestBuilder<BarBack>()
            .setInitialDelay(1, TimeUnit.MINUTES)
            .setBackoffCriteria(BackoffPolicy.LINEAR, 1, TimeUnit.MINUTES)
            .build()
        WorkManager.getInstance(app).enqueueUniqueWork(NAME, ExistingWorkPolicy.REPLACE, back)
      }
    }

    fun done(context: Context) {
      val app = context.applicationContext
      line.execute { WorkManager.getInstance(app).cancelUniqueWork(NAME) }
    }
  }
}

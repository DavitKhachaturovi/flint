package app.flintnotes.widgets

import android.content.Context
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * The write bar is hidden while it is the window. Should Android stop Flint just then, this brings it
 * back: a bar that is gone for good would be worse than no movement at all.
 */
class BarBack(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    Widgets.drawAll(applicationContext)
    return Result.success()
  }

  companion object {
    private const val NAME = "flint-bar-back"

    fun expect(context: Context) {
      val back = OneTimeWorkRequestBuilder<BarBack>().setInitialDelay(1, TimeUnit.MINUTES).build()
      WorkManager.getInstance(context).enqueueUniqueWork(NAME, ExistingWorkPolicy.REPLACE, back)
    }

    fun done(context: Context) {
      WorkManager.getInstance(context).cancelUniqueWork(NAME)
    }
  }
}

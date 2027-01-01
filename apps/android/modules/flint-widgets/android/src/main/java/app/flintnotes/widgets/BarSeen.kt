package app.flintnotes.widgets

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import java.io.FileNotFoundException

/**
 * Tells when the home screen has drawn the write bar anew: while a window opens it puts that off for
 * half a second or more, and says nothing. So the bar holds a picture from here, of nothing: the home screen
 * asks for it in the moment it draws the bar. Nothing can be read here, by anyone.
 */
class BarSeen : ContentProvider() {
  override fun onCreate() = true

  override fun openFile(uri: Uri, mode: String) = seen(uri)

  override fun openTypedAssetFile(
    uri: Uri,
    mimeTypeFilter: String,
    opts: Bundle?,
    signal: CancellationSignal?,
  ) = seen(uri)

  private fun seen(uri: Uri): Nothing {
    uri.lastPathSegment?.let {
      Log.d("FlintBar", "drawn after ${SystemClock.elapsedRealtime() - (it.substringBefore('-').toLongOrNull() ?: 0)} ms")
      main.post { done(it) }
    }
    throw FileNotFoundException("nothing here")
  }

  override fun getType(uri: Uri): String? = null

  override fun query(
    uri: Uri,
    projection: Array<String>?,
    selection: String?,
    selectionArgs: Array<String>?,
    sortOrder: String?,
  ) = null

  override fun insert(uri: Uri, values: ContentValues?) = null

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<String>?) = 0

  override fun update(
    uri: Uri,
    values: ContentValues?,
    selection: String?,
    selectionArgs: Array<String>?,
  ) = 0

  companion object {
    private val main = Handler(Looper.getMainLooper())
    private val waiting = mutableMapOf<String, () -> Unit>()
    private var count = 0

    /** The picture to put in the bar; `then` once it was asked for, or after `most` ms. */
    fun next(context: Context, most: Long, then: () -> Unit): Uri {
      val name = "${SystemClock.elapsedRealtime()}-${count++}"
      waiting[name] = then
      main.postDelayed({ done(name) }, most)
      return Uri.parse("content://${context.packageName}.bar-seen/$name")
    }

    private fun done(name: String) {
      waiting.remove(name)?.invoke()
    }
  }
}

package app.flintnotes.system

import android.app.Activity
import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.media.MediaMetadataRetriever
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.os.PowerManager
import android.provider.ContactsContract
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID

/**
 * What Flint asks of Android around its lists: photos and files into `attachments/` and out to other
 * apps (MOB-09), what other apps share to Flint (MOB-03), the New task shortcut (MOB-02), Export
 * (MOB-12) and the bundled fonts (D-60).
 */
class FlintSystemModule : Module() {
  private companion object {
    const val PICK = 4101
    const val CAMERA = 4102
    const val EXPORT = 4103
    const val CONTACT = 4104
    const val NEW_TASK = "app.flintnotes.NEW_TASK"
  }

  private var picking: Pair<Promise, String>? = null
  private var exporting: Pair<Promise, String>? = null
  private var photo: File? = null
  private var contact: Promise? = null
  private var unlocking: CancellationSignal? = null

  /** Started by another app's share or the shortcut, until JavaScript takes it. */
  private var launch: Map<String, Any?>? = null

  private var watching: ConnectivityManager.NetworkCallback? = null

  private fun kindOf(capabilities: NetworkCapabilities?): String =
    when {
      capabilities == null -> "none"
      // A VPN has the transport of what is under it as well.
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
        capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "wifi"
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile"
      else -> "wifi"
    }

  private fun network(): String =
    try {
      val manager = context.getSystemService(ConnectivityManager::class.java)
      kindOf(manager.getNetworkCapabilities(manager.activeNetwork))
    } catch (error: RuntimeException) {
      "none"
    }

  private fun watchNetwork() {
    val callback =
      object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
          sendEvent("onNetwork", mapOf("network" to kindOf(capabilities)))
        }

        override fun onLost(network: Network) {
          sendEvent("onNetwork", mapOf("network" to "none"))
        }
      }
    context.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(callback)
    watching = callback
  }

  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "Flint isn't running" }

  private val root: File
    get() = File(context.filesDir, "Flint")

  // ── Shares and the shortcut ──

  private fun remember(intent: Intent?) {
    if (intent == null || intent.getBooleanExtra("flintTaken", false)) return
    // Opened again from Recents: the same intent, long dealt with.
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
    val uris =
      when (intent.action) {
        Intent.ACTION_SEND ->
          listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        Intent.ACTION_SEND_MULTIPLE ->
          IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
            ?: emptyList()
        // An invite link (SPACE-06): this app's own address, or flintnotes.app/join.
        Intent.ACTION_VIEW -> emptyList()
        NEW_TASK -> emptyList()
        else -> return
      }
    intent.putExtra("flintTaken", true)
    if (intent.action == Intent.ACTION_VIEW) {
      val link = intent.dataString ?: return
      launch = mapOf("kind" to "join", "link" to link.take(2000))
      return
    }
    launch =
      if (intent.action == NEW_TASK) mapOf("kind" to "new-task")
      else
        mapOf(
          "kind" to "share",
          "text" to (intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() ?: ""),
          "subject" to (intent.getStringExtra(Intent.EXTRA_SUBJECT) ?: ""),
          "files" to uris.filter(::fromOutside).map { describe(it) },
        )
  }

  /** Another app's content only: never a path, nor Flint's own files handed back to it. */
  private fun fromOutside(uri: Uri): Boolean =
    uri.scheme == ContentResolver.SCHEME_CONTENT &&
      uri.authority?.startsWith(context.packageName) != true

  /** The note editor's: the only web view Flint has (docs/05 §8). */
  private fun webView(view: View): WebView? {
    if (view is WebView) return view
    if (view !is ViewGroup) return null
    return (0 until view.childCount).firstNotNullOfOrNull { webView(view.getChildAt(it)) }
  }

  // ── Files in and out ──

  private fun describe(uri: Uri): Map<String, Any?> {
    var name = ""
    var size = -1.0
    runCatching {
      context.contentResolver
        .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
        ?.use {
          if (it.moveToFirst()) {
            name = it.getString(0) ?: ""
            if (!it.isNull(1)) size = it.getLong(1).toDouble()
          }
        }
    }
    return mapOf(
      "uri" to uri.toString(),
      "name" to name,
      "size" to size,
      "mime" to (context.contentResolver.getType(uri) ?: ""),
    )
  }

  private fun extension(uri: Uri): String {
    val named = (describe(uri)["name"] as String).substringAfterLast('.', "")
    val typed =
      MimeTypeMap.getSingleton().getExtensionFromMimeType(context.contentResolver.getType(uri))
    return (named.ifEmpty { typed ?: "bin" }).lowercase().filter { it.isLetterOrDigit() }.take(12)
  }

  /** Copies one into `attachments/` as it is (D-165 Q6): flushed, then given its name. */
  private fun take(uri: Uri, base: String): Map<String, Any?> {
    val folder = File(root, "attachments").apply { mkdirs() }
    val extension = extension(uri).ifEmpty { "bin" }
    var target = File(folder, "$base.$extension")
    var count = 2
    while (target.exists()) target = File(folder, "$base-${count++}.$extension")
    val temporary = File(folder, "." + UUID.randomUUID().toString() + ".tmp")
    try {
      val input = context.contentResolver.openInputStream(uri) ?: throw IOException("can't be read")
      input.use { from ->
        FileOutputStream(temporary).use {
          from.copyTo(it)
          it.fd.sync()
        }
      }
      if (!temporary.renameTo(target)) throw IOException("can't be saved")
    } finally {
      temporary.delete()
    }
    return describe(uri) + mapOf("path" to "attachments/" + target.name)
  }

  private fun attachment(path: String): File {
    val file = File(root, path).canonicalFile
    val folder = file.parentFile
    // Your own `attachments/`, or that of a space, `Spaces/<name>/attachments/` (SPACE-11).
    val own = folder == File(root, "attachments").canonicalFile
    val space =
      folder?.name == "attachments" &&
        folder.parentFile?.parentFile == File(root, "Spaces").canonicalFile
    if (!(own || space) || !file.isFile) throw IOException("not an attachment")
    return file
  }

  private fun shared(file: File): Uri =
    FileProvider.getUriForFile(context, context.packageName + ".attachments", file)

  private fun export(tree: Uri, name: String): Int {
    val resolver = context.contentResolver
    var count = 0
    fun make(parent: Uri, type: String, child: String): Uri =
      DocumentsContract.createDocument(resolver, parent, type, child)
        ?: throw IOException("the folder can't be written")
    fun copy(folder: File, into: Uri) {
      for (file in folder.listFiles()?.sortedBy { it.name } ?: emptyList()) {
        if (file.name == "tmp" && folder.name == ".flint" || file.name.endsWith(".tmp")) continue
        if (file.isDirectory) copy(file, make(into, DocumentsContract.Document.MIME_TYPE_DIR, file.name))
        else {
          // No type of its own: Android would add an extension to the name.
          val target = make(into, "application/octet-stream", file.name)
          val output = resolver.openOutputStream(target) ?: throw IOException("a file can't be written")
          output.use { to -> file.inputStream().use { it.copyTo(to) } }
          count++
        }
      }
    }
    val top = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
    copy(root, make(top, DocumentsContract.Document.MIME_TYPE_DIR, name))
    return count
  }

  private fun documents(vararg types: String): Intent =
    Intent(Intent.ACTION_OPEN_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType("*/*")
      .putExtra(Intent.EXTRA_MIME_TYPES, types)
      .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)

  /** Android's photo picker, which needs no permission; Android 12 has only the file browser. */
  private fun photos(): Intent =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
      Intent(MediaStore.ACTION_PICK_IMAGES)
        .putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, minOf(20, MediaStore.getPickImagesMaxLimit()))
    else documents("image/*", "video/*")

  private fun start(intent: Intent, code: Int, promise: Promise): Boolean {
    val activity = appContext.currentActivity
    if (activity == null) {
      promise.reject("NO_ACTIVITY", "Flint isn't in front", null)
      return false
    }
    return try {
      activity.startActivityForResult(intent, code)
      true
    } catch (error: ActivityNotFoundException) {
      promise.reject("NO_APP", "No app on this phone can do that", error)
      false
    }
  }

  override fun definition() = ModuleDefinition {
    Name("FlintSystem")

    Constant("root") { Uri.fromFile(root).toString() }

    Events("onNetwork")

    /** `wifi` (or a cable), `mobile` or `none` (D-224 Q3: what syncs on mobile data). */
    Function("network") { network() }

    OnDestroy {
      watching?.let { callback ->
        runCatching {
          context.getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(callback)
        }
      }
      watching = null
    }

    OnCreate {
      runCatching { watchNetwork() }
      runCatching { Fonts.register(context) }
      runCatching {
        ShortcutManagerCompat.setDynamicShortcuts(
          context,
          listOf(
            ShortcutInfoCompat.Builder(context, "new-task")
              .setShortLabel("New task")
              .setIcon(IconCompat.createWithResource(context, R.drawable.flint_new_task))
              .setIntent(
                (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent())
                  .setAction(NEW_TASK),
              )
              .build(),
          ),
        )
      }
    }

    OnNewIntent { remember(it) }

    /** What Flint was opened for, once: a share, or the New task shortcut. */
    Function("takeLaunch") {
      remember(appContext.currentActivity?.intent)
      launch.also { launch = null }
    }

    /** Back to the app that shared something. */
    Function("leave") { appContext.currentActivity?.moveTaskToBack(true) }

    /** Copies shared content into `attachments/`. */
    AsyncFunction("importShared") { uris: List<String>, base: String ->
      uris.map(Uri::parse).filter(::fromOutside).map { take(it, base) }
    }

    /** `gallery`, `file` or `camera`; the copies in `attachments/`, none when nothing was chosen. */
    AsyncFunction("pick") { kind: String, base: String, promise: Promise ->
      picking?.first?.resolve(emptyList<Any>())
      picking = Pair(promise, base)
      val started =
        if (kind == "camera") {
          val file = File(File(context.cacheDir, "camera").apply { mkdirs() }, "$base.jpg")
          photo = file
          val target = shared(file)
          val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, target)
          intent.clipData = ClipData.newRawUri("", target)
          intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
          start(intent, CAMERA, promise)
        } else {
          start(if (kind == "gallery") photos() else documents("*/*"), PICK, promise)
        }
      if (!started) picking = null
    }

    /**
     * SPACE-05: Android's own contacts, to pick one e-mail address; null when none was. Flint sees
     * only the one picked, and needs no permission for it.
     */
    AsyncFunction("pickEmail") { promise: Promise ->
      contact?.resolve(null)
      contact = promise
      val intent = Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Email.CONTENT_URI)
      if (!start(intent, CONTACT, promise)) contact = null
    }

    /** Copies the Flint folder, as plain files, into a new folder where the user chooses. */
    AsyncFunction("export") { name: String, promise: Promise ->
      exporting?.first?.resolve(-1)
      exporting = Pair(promise, name)
      if (!start(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), EXPORT, promise)) exporting = null
    }

    OnActivityResult { _, result ->
      val ok = result.resultCode == Activity.RESULT_OK
      when (result.requestCode) {
        PICK, CAMERA -> {
          val (promise, base) = picking ?: return@OnActivityResult
          picking = null
          val camera = photo
          val data = result.data
          val clip = data?.clipData
          val uris =
            when {
              !ok -> emptyList()
              result.requestCode == CAMERA -> listOfNotNull(camera?.let { shared(it) })
              clip != null -> (0 until clip.itemCount).map { clip.getItemAt(it).uri }
              else -> listOfNotNull(data?.data)
            }
          Thread {
            try {
              promise.resolve(uris.map { take(it, base) })
            } catch (error: Exception) {
              promise.reject("NOT_ADDED", error.message ?: "It couldn't be added", error)
            } finally {
              camera?.delete()
              photo = null
            }
          }.start()
        }
        CONTACT -> {
          val promise = contact ?: return@OnActivityResult
          contact = null
          val uri = result.data?.data
          val address =
            if (!ok || uri == null) null
            else
              runCatching {
                val column = ContactsContract.CommonDataKinds.Email.ADDRESS
                context.contentResolver.query(uri, arrayOf(column), null, null, null)?.use {
                  if (it.moveToFirst()) it.getString(0) else null
                }
              }.getOrNull()
          promise.resolve(address)
        }
        EXPORT -> {
          val (promise, name) = exporting ?: return@OnActivityResult
          exporting = null
          val tree = result.data?.data
          if (!ok || tree == null) {
            promise.resolve(-1)
            return@OnActivityResult
          }
          Thread {
            try {
              promise.resolve(export(tree, name))
            } catch (error: Exception) {
              promise.reject("NOT_EXPORTED", error.message ?: "The copy couldn't be made", error)
            }
          }.start()
        }
      }
    }

    /** Android's Open with, for reading only. */
    AsyncFunction("open") { path: String ->
      val file = attachment(path)
      val type =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
          ?: "application/octet-stream"
      val intent =
        Intent(Intent.ACTION_VIEW)
          .setDataAndType(shared(file), type)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      val activity = appContext.currentActivity ?: throw IOException("Flint isn't in front")
      activity.startActivity(Intent.createChooser(intent, null))
    }

    /** A video's first frame as a picture in the cache; null when there is none to be had. */
    AsyncFunction("firstFrame") { path: String ->
      val file = attachment(path)
      val target = File(File(context.cacheDir, "frames").apply { mkdirs() }, Integer.toHexString(file.path.hashCode()) + "-" + file.name + ".jpg")
      if (!target.exists()) {
        val reader = MediaMetadataRetriever()
        val frame =
          try {
            reader.setDataSource(file.path)
            reader.getScaledFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 960, 960)
          } catch (error: RuntimeException) {
            null
          } finally {
            reader.release()
          } ?: return@AsyncFunction null
        FileOutputStream(target).use { frame.compress(Bitmap.CompressFormat.JPEG, 82, it) }
      }
      Uri.fromFile(target).toString()
    }

    /**
     * The keyboard for the note editor: a page in a web view can take the cursor by itself, but not
     * bring the keyboard, and the web view has to have Android's focus first.
     */
    AsyncFunction("showEditorKeyboard") {
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      val editor = webView(activity.window.decorView) ?: return@AsyncFunction false
      editor.requestFocus()
      activity.getSystemService(InputMethodManager::class.java).showSoftInput(editor, 0)
    }.runOnQueue(Queues.MAIN)

    /** Whether Flint may work while the phone sleeps: its battery use is Unrestricted (MOB-13). */
    Function("worksAsleep") {
      context.getSystemService(PowerManager::class.java)
        .isIgnoringBatteryOptimizations(context.packageName)
    }

    /** Android's own question for it, answered with one tap; else Flint's page in its settings. */
    Function("askToWorkAsleep") {
      val flint = Uri.parse("package:" + context.packageName)
      val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, flint)
      val page = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, flint)
      try {
        context.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (error: ActivityNotFoundException) {
        context.startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }

    // ── Locked notes (NOTE-11, MOB-21) ──

    /** Whether the phone has a screen lock at all: without one there is nothing to ask for. */
    Function("hasScreenLock") {
      context.getSystemService(KeyguardManager::class.java).isDeviceSecure
    }

    /** Android's own sheet: fingerprint or face, or the PIN, pattern or password. */
    AsyncFunction("unlock") { title: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing) {
        promise.resolve("failed")
        return@AsyncFunction
      }
      if (!context.getSystemService(KeyguardManager::class.java).isDeviceSecure) {
        promise.resolve("none")
        return@AsyncFunction
      }
      unlocking?.cancel()
      val signal = CancellationSignal()
      unlocking = signal
      BiometricPrompt.Builder(activity)
        .setTitle(title)
        .setAllowedAuthenticators(
          BiometricManager.Authenticators.BIOMETRIC_WEAK or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL,
        )
        // A face that was seen is enough: no button to press after it.
        .setConfirmationRequired(false)
        .build()
        .authenticate(
          signal,
          activity.mainExecutor,
          object : BiometricPrompt.AuthenticationCallback() {
            // Once each: Android calls either of these last. (A finger not recognised isn't the end.)
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              promise.resolve("verified")
            }

            override fun onAuthenticationError(code: Int, message: CharSequence) {
              promise.resolve(
                when (code) {
                  BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL -> "none"
                  BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE,
                  BiometricPrompt.BIOMETRIC_ERROR_UNABLE_TO_PROCESS,
                  BiometricPrompt.BIOMETRIC_ERROR_VENDOR -> "failed"
                  else -> "cancelled"
                },
              )
            }
          },
        )
    }.runOnQueue(Queues.MAIN)

    /** Where a screen lock is set up. */
    Function("openLockSettings") {
      val settings = Intent(Settings.ACTION_BIOMETRIC_ENROLL).putExtra(
        Settings.EXTRA_BIOMETRIC_AUTHENTICATORS_ALLOWED,
        BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      try {
        context.startActivity(settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (error: ActivityNotFoundException) {
        context.startActivity(
          Intent(Settings.ACTION_SECURITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      }
    }

    /** While a locked note is open: no screenshots, and a blank card among the recent apps. */
    AsyncFunction("keepPrivate") { on: Boolean ->
      val window = appContext.currentActivity?.window ?: return@AsyncFunction
      if (on) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }.runOnQueue(Queues.MAIN)

    /** The phone's name from Android's settings, for "On this phone". */
    Function("deviceName") {
      Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)
        ?: android.os.Build.MODEL
    }
  }
}

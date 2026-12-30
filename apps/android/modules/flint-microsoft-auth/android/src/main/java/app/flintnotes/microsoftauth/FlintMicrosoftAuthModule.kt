package app.flintnotes.microsoftauth

import android.content.Intent
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.MessageDigest
import java.security.SecureRandom

/** The one sign-in under way, between the app and its activities. */
internal object SignIns {
  private var promise: Promise? = null

  val waiting: Boolean
    @Synchronized get() = promise != null

  @Synchronized
  fun start(next: Promise) {
    promise?.resolve(null)
    promise = next
  }

  /** The address Microsoft answered with, or null when its page was closed. */
  @Synchronized
  fun end(answer: String?) {
    promise?.resolve(answer)
    promise = null
  }

  @Synchronized
  fun fail(code: String, message: String) {
    promise?.reject(code, message, null)
    promise = null
  }
}

/**
 * What Microsoft's sign-in needs from Android (D-223, docs/05 §8): its page in the phone's browser,
 * random values for it, and a safe for the sign-in. The requests themselves are the app's.
 */
class FlintMicrosoftAuthModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("FlintMicrosoftAuth")

    /** Where Microsoft sends the answer: only this package takes that address. */
    Constant("redirect") { "${context.packageName}://auth" }

    /** PKCE's verifier with its challenge (S256), and a `state`. */
    Function("secrets") {
      val verifier = random(48)
      val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
      mapOf("verifier" to verifier, "challenge" to text(digest), "state" to random(24))
    }

    AsyncFunction("open") { page: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("NO_ACTIVITY", "Flint isn't in the foreground", null)
        return@AsyncFunction
      }
      SignIns.start(promise)
      try {
        activity.startActivity(
          Intent(activity, SignInActivity::class.java).putExtra(SignInActivity.PAGE, page)
        )
      } catch (error: Exception) {
        SignIns.fail("OPEN_FAILED", error.message ?: "The browser didn't open")
      }
    }

    AsyncFunction("keep") { secret: String -> Safe(context).write(secret) }

    AsyncFunction("kept") { Safe(context).read() }

    AsyncFunction("forget") { Safe(context).forget() }
  }

  private fun random(bytes: Int): String = text(ByteArray(bytes).also { SecureRandom().nextBytes(it) })

  private fun text(bytes: ByteArray): String =
    Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
}

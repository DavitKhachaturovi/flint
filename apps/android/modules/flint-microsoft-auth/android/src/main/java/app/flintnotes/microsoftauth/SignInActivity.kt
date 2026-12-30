package app.flintnotes.microsoftauth

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.browser.customtabs.CustomTabsIntent

/**
 * One sign-in in the phone's browser. It stands under the browser's tab in Flint's own task: the
 * answer (`RedirectActivity`) comes to it and closes the tab over it; seen again without an answer,
 * the tab was closed. Leaving for an authenticator app and coming back is neither.
 */
class SignInActivity : Activity() {
  private var opened = false

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    opened = state?.getBoolean(OPENED) ?: false
  }

  override fun onSaveInstanceState(state: Bundle) {
    super.onSaveInstanceState(state)
    state.putBoolean(OPENED, opened)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
  }

  override fun onResume() {
    super.onResume()
    val answer = intent.getStringExtra(ANSWER)
    if (answer != null || opened) {
      finish()
      SignIns.end(answer)
      return
    }
    opened = true
    val page = intent.getStringExtra(PAGE)
    try {
      CustomTabsIntent.Builder()
        .setShareState(CustomTabsIntent.SHARE_STATE_OFF)
        .build()
        .launchUrl(this, Uri.parse(page))
    } catch (error: ActivityNotFoundException) {
      finish()
      SignIns.fail("NO_BROWSER", "This phone has no browser to sign in with")
    }
  }

  companion object {
    const val PAGE = "page"
    const val ANSWER = "answer"
    private const val OPENED = "opened"
  }
}

/** Where the browser goes after the sign-in: hands the address to the waiting `SignInActivity`. */
class RedirectActivity : Activity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    // Any app and any page can open this address: without a sign-in under way it does nothing.
    // (Whether the answer belongs to it is checked by its `state`, in the app.)
    if (SignIns.waiting)
      startActivity(
        Intent(this, SignInActivity::class.java)
          .putExtra(SignInActivity.ANSWER, intent.dataString)
          .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      )
    finish()
  }
}

package app.flintnotes.googleauth

import android.accounts.Account
import android.accounts.AccountManager
import android.app.Activity
import android.content.Context
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationRequest.ResourceParameter
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Google sign-in for Drive on Android (MOB-13, D-165, docs/05 §8): Google's authorization API asks
 * for the drive.file scope with Flint's Android OAuth client (the app's package and signing
 * certificate, registered in the Flint Cloud project). After the first consent, access tokens come
 * from Google Play services without asking again. Nothing here stores a token.
 */
class FlintGoogleAuthModule : Module() {
  private var pending: Promise? = null
  private var choosing: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("FlintGoogleAuth")

    /**
     * Android's own list of the phone's Google accounts, with "Add account"; the address chosen, or
     * null when it was closed. Flint learns of no other account and needs no permission for it.
     */
    AsyncFunction("chooseAccount") { current: String?, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("NO_ACTIVITY", "Flint isn't in the foreground", null)
        return@AsyncFunction
      }
      choosing?.resolve(null)
      choosing = promise
      val account = current?.let { Account(it, GOOGLE) }
      val intent =
        AccountManager.newChooseAccountIntent(account, null, arrayOf(GOOGLE), null, null, null, null)
      try {
        activity.startActivityForResult(intent, CHOOSE_CODE)
      } catch (error: Exception) {
        choosing = null
        promise.reject("CHOOSE_FAILED", error.message, error)
      }
    }

    /**
     * An access token for `scopes` of that account. `interactive`: Google's consent screen may show
     * (Connect); otherwise a token is only returned when consent was given before, also with no
     * screen of Flint's open (background syncs).
     */
    AsyncFunction("authorize") { email: String, scopes: List<String>, interactive: Boolean, promise: Promise ->
      val activity = appContext.currentActivity
      val context = activity ?: appContext.reactContext
      if (context == null || (interactive && activity == null)) {
        promise.reject("NO_ACTIVITY", "Flint isn't in the foreground", null)
        return@AsyncFunction
      }
      val request = AuthorizationRequest.builder()
        .setRequestedScopes(scopes.map { Scope(it) })
        .setAccount(Account(email, GOOGLE))
        .build()
      ask(context, activity.takeIf { interactive }, request, promise)
    }

    /**
     * SPACE-06 (D-227): Google's own page with exactly these files, for the user to pick: only that
     * lets Flint open files shared with them, with the same drive.file scope. What was picked is
     * found out by opening the files, not from the answer.
     */
    AsyncFunction("pickFiles") { email: String, scope: String, files: List<String>, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("NO_ACTIVITY", "Flint isn't in the foreground", null)
        return@AsyncFunction
      }
      val request = AuthorizationRequest.builder()
        .setRequestedScopes(listOf(Scope(scope)))
        .setAccount(Account(email, GOOGLE))
        .setOptOutIncludingGrantedScopes(true)
        .setPrompt(AuthorizationRequest.Prompt.CONSENT)
        .addResourceParameter(ResourceParameter.PICKER_OAUTH_TRIGGER, "true")
        .addResourceParameter(ResourceParameter.PICKER_ALLOW_MULTIPLE, "true")
        .addResourceParameter(ResourceParameter.PICKER_FILE_IDS, files.joinToString(","))
        .build()
      ask(activity, activity, request, promise)
    }

    /** Forgets a token Google Play services cached (Drive said 401): the next authorize gets a new one. */
    AsyncFunction("clearToken") { token: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      Identity.getAuthorizationClient(context)
        .clearToken(ClearTokenRequest.builder().setToken(token).build())
        .addOnSuccessListener { promise.resolve(null) }
        .addOnFailureListener { error -> promise.reject(codeOf(error), error.message, error) }
    }

    OnActivityResult { activity: Activity, payload ->
      if (payload.requestCode == CHOOSE_CODE) {
        val chosen = payload.data?.getStringExtra(AccountManager.KEY_ACCOUNT_NAME)
        choosing?.resolve(chosen.takeIf { payload.resultCode == Activity.RESULT_OK })
        choosing = null
        return@OnActivityResult
      }
      if (payload.requestCode != REQUEST_CODE) return@OnActivityResult
      val promise = pending ?: return@OnActivityResult
      pending = null
      if (payload.resultCode != Activity.RESULT_OK) {
        promise.reject("CANCELLED", "Sign-in cancelled", null)
        return@OnActivityResult
      }
      try {
        val result = Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(payload.data)
        promise.resolve(tokenOf(result))
      } catch (error: ApiException) {
        promise.reject(codeOf(error), error.message, error)
      }
    }
  }

  /** `activity`: Google's page may open over it; null: only without one. */
  private fun ask(context: Context, activity: Activity?, request: AuthorizationRequest, promise: Promise) {
    Identity.getAuthorizationClient(context)
      .authorize(request)
      .addOnSuccessListener { result ->
        if (!result.hasResolution()) {
          promise.resolve(tokenOf(result))
          return@addOnSuccessListener
        }
        val intent = result.pendingIntent
        if (intent == null || activity == null) {
          promise.reject("NEEDS_CONSENT", "Google needs you to allow access again", null)
          return@addOnSuccessListener
        }
        if (pending != null) {
          promise.reject("BUSY", "A sign-in is already open", null)
          return@addOnSuccessListener
        }
        pending = promise
        try {
          activity.startIntentSenderForResult(intent.intentSender, REQUEST_CODE, null, 0, 0, 0, null)
        } catch (error: Exception) {
          pending = null
          promise.reject("CONSENT_FAILED", error.message, error)
        }
      }
      .addOnFailureListener { error -> promise.reject(codeOf(error), error.message, error) }
  }

  private fun tokenOf(result: AuthorizationResult): Map<String, Any?> =
    mapOf(
      "accessToken" to result.accessToken,
      "scopes" to result.grantedScopes.toList(),
    )

  private fun codeOf(error: Exception): String =
    if (error is ApiException) "GOOGLE_${error.statusCode}" else "AUTH_FAILED"

  companion object {
    private const val REQUEST_CODE = 0x464c // "FL"
    private const val CHOOSE_CODE = 0x464d
    private const val GOOGLE = "com.google"
  }
}

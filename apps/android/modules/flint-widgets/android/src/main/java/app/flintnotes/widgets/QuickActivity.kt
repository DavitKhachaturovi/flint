package app.flintnotes.widgets

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.text.InputType
import android.transition.ChangeBounds
import android.transition.TransitionManager
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.animation.DecelerateInterpolator
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import androidx.core.content.edit
import androidx.core.widget.doAfterTextChanged
import kotlin.math.max

/**
 * MOB-23: the small window to write a task or a note in, over whatever is on screen. It is Android's
 * own, not React Native's, so that it is there at once. It knows nothing of the lists, and puts what
 * is written into the queue. Over the lock screen it shows nothing that was written before.
 */
class QuickActivity : Activity() {
  private lateinit var field: EditText
  private lateinit var card: View
  private lateinit var scrim: View
  private var note = false
  private var list = ""
  private var name = ""
  private var pinned = false
  private var locked = false
  private var over = false
  /** It was on screen: before that, Android may stop it while the phone wakes or is unlocked. */
  private var seen = false
  private var lift = 0
  private var shownLines = 1

  private val prefs
    get() = getSharedPreferences("flint-widgets", Context.MODE_PRIVATE)

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val keyguard = getSystemService(KeyguardManager::class.java)
    locked = keyguard.isKeyguardLocked
    if (locked)
      if (Quick.mayWriteLocked(this)) {
        setShowWhenLocked(true)
        setTurnScreenOn(true)
      } else {
        setTurnScreenOn(true)
        keyguard.requestDismissKeyguard(
          this,
          object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() {
              locked = false
              if (field.text.isNotBlank()) return
              take(intent)
              restore()
            }
          },
        )
      }
    window.setDecorFitsSystemWindows(false)
    window.isNavigationBarContrastEnforced = false
    setContentView(R.layout.flint_quick)
    field = findViewById(R.id.flint_text)
    card = findViewById(R.id.flint_card)
    scrim = findViewById(R.id.flint_scrim)
    window.insetsController?.setSystemBarsAppearance(
      0,
      WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
    )
    for (id in listOf(R.id.flint_text, R.id.flint_where))
      findViewById<TextView>(id).typeface = Fonts.get(this, 400)
    for (id in listOf(R.id.flint_as_task, R.id.flint_as_note))
      findViewById<TextView>(id).typeface = Fonts.get(this, 500)
    findViewById<View>(R.id.flint_as_task).setOnClickListener { write(false) }
    findViewById<View>(R.id.flint_as_note).setOnClickListener { write(true) }
    findViewById<View>(R.id.flint_send).setOnClickListener { save() }
    scrim.setOnClickListener { close() }
    field.setOnEditorActionListener { _, action, event ->
      // (Enter on a real keyboard comes as a key.)
      val enter = action == EditorInfo.IME_NULL && event?.action == android.view.KeyEvent.ACTION_DOWN
      if (!note && (action == EditorInfo.IME_ACTION_DONE || enter)) save()
      !note
    }
    // One line until the text needs a second; from the third on it scrolls in there.
    field.doAfterTextChanged {
      val lines = field.lineCount.coerceIn(1, 2)
      if (lines == shownLines) return@doAfterTextChanged
      shownLines = lines
      TransitionManager.beginDelayedTransition(
        findViewById(R.id.flint_quick),
        ChangeBounds().setDuration(120),
      )
    }
    if (android.os.Build.VERSION.SDK_INT >= 33)
      onBackInvokedDispatcher.registerOnBackInvokedCallback(
        OnBackInvokedDispatcher.PRIORITY_DEFAULT,
      ) { close() }
    take(intent)
    if (state == null) restore() else write(state.getBoolean("note"))
    rise()
  }

  @Deprecated("Android 12 has no other")
  override fun onBackPressed() = close()

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    // What is being written stays what it is.
    if (field.text.isBlank()) take(intent)
    field.requestFocus()
  }

  override fun onSaveInstanceState(state: Bundle) {
    super.onSaveInstanceState(state)
    state.putBoolean("note", note)
  }

  /** From the app list or a phone's button (the alias) it says nothing more, whoever sent it. */
  private fun take(intent: Intent) {
    val own = intent.component?.className == QuickActivity::class.java.name && !locked
    list = if (own) intent.getStringExtra("list") ?: "" else ""
    name = if (own) intent.getStringExtra("name") ?: "" else ""
    pinned = own && intent.getBooleanExtra("pinned", false)
    write(intent.getBooleanExtra("note", false))
  }

  private fun write(asNote: Boolean) {
    note = asNote
    findViewById<TextView>(R.id.flint_as_task).choose(!asNote)
    findViewById<TextView>(R.id.flint_as_note).choose(asNote)
    field.hint = if (asNote) "Write it down" else "What needs doing?"
    findViewById<TextView>(R.id.flint_where).text =
      if (asNote) "to Notes" else "to ${name.ifEmpty { "Inbox" }}"
    // A task's Enter saves, though a long one shows on several lines; a note's is a new line.
    val text =
      InputType.TYPE_CLASS_TEXT or
        InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
        InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
    val at = field.selectionStart
    field.setRawInputType(if (asNote) text or InputType.TYPE_TEXT_FLAG_MULTI_LINE else text)
    field.imeOptions =
      (if (asNote) EditorInfo.IME_ACTION_NONE else EditorInfo.IME_ACTION_DONE) or
        EditorInfo.IME_FLAG_NO_EXTRACT_UI
    getSystemService(android.view.inputmethod.InputMethodManager::class.java).restartInput(field)
    if (at >= 0) field.setSelection(at)
  }

  private fun TextView.choose(on: Boolean) {
    isSelected = on
    setTextColor(getColor(if (on) R.color.flint_highlight else R.color.flint_secondary))
  }

  private fun save() {
    val text = field.text.toString()
    if (over || text.isBlank()) return
    if (!Outbox.write(this, text, note, list, pinned)) {
      Toast.makeText(this, "That couldn’t be saved. The phone may be full.", Toast.LENGTH_LONG).show()
      return
    }
    over = true
    FlintRun.now(this)
    Toast.makeText(
      this,
      if (locked) "Saved" else if (note) "Saved to Notes" else "Saved to ${name.ifEmpty { "Inbox" }}",
      Toast.LENGTH_SHORT,
    ).show()
    fall()
  }

  /** Closed without saving: what was written is there again next time, for a day. */
  private fun close() {
    if (over) return
    keep()
    over = true
    fall()
  }

  private fun keep() {
    val text = field.text.toString()
    if (locked && text.isBlank()) return
    // One written before that this window couldn't show stays, above this one.
    val before = if (locked) prefs.getString(DRAFT, "") ?: "" else ""
    val both = listOf(before, text).filter { it.isNotBlank() }.joinToString("\n")
    prefs.edit(commit = true) {
      putString(DRAFT, both)
      putBoolean(DRAFT_NOTE, note)
      putLong(DRAFT_AT, System.currentTimeMillis())
    }
  }

  private fun restore() {
    // Not on the lock screen: anyone could read it there.
    if (locked) return
    val text = prefs.getString(DRAFT, "") ?: ""
    val fresh = System.currentTimeMillis() - prefs.getLong(DRAFT_AT, 0) < 24 * 60 * 60_000L
    prefs.edit(commit = true) { remove(DRAFT) }
    if (text.isBlank() || !fresh) return
    field.setText(text)
    field.setSelection(text.length)
    if (prefs.getBoolean(DRAFT_NOTE, false)) write(true)
  }

  override fun onWindowFocusChanged(focus: Boolean) {
    super.onWindowFocusChanged(focus)
    if (focus) seen = true
  }

  override fun onStop() {
    super.onStop()
    if (over || !seen || isChangingConfigurations) return
    // Another app, or the screen went off.
    over = true
    keep()
    finishAndRemoveTask()
  }

  // ── Motion (docs/03 §5): it never holds up a key ──

  private fun rise() {
    val root = findViewById<View>(R.id.flint_quick)
    root.setOnApplyWindowInsetsListener { _, insets ->
      val keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom
      val bars = insets.getInsets(WindowInsets.Type.systemBars()).bottom
      lift = max(keyboard, bars)
      if (!over) card.animate().translationY(-lift.toFloat()).alpha(1f).setDuration(SHORT).start()
      WindowInsets.CONSUMED
    }
    card.alpha = 0f
    card.translationY = 40 * resources.displayMetrics.density
    scrim.animate().alpha(1f).setDuration(SHORT).start()
    card.animate()
      .alpha(1f)
      .translationY(-lift.toFloat())
      .setInterpolator(DecelerateInterpolator())
      .setDuration(SHORT)
      .start()
    field.requestFocus()
    window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(Color.TRANSPARENT))
  }

  private fun fall() {
    window.insetsController?.hide(WindowInsets.Type.ime())
    scrim.animate().alpha(0f).setDuration(SHORT).start()
    card.animate()
      .alpha(0f)
      .translationYBy(40 * resources.displayMetrics.density)
      .setDuration(SHORT)
      .withEndAction { finishAndRemoveTask() }
      .start()
  }

  private companion object {
    const val DRAFT = "draft"
    const val DRAFT_NOTE = "draft-note"
    const val DRAFT_AT = "draft-at"
    const val SHORT = 200L
  }
}

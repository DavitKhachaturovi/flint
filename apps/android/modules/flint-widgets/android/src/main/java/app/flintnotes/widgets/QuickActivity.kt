package app.flintnotes.widgets

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.RectF
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.text.SpannableString
import android.text.Spanned
import android.text.style.LeadingMarginSpan
import android.transition.ChangeBounds
import android.transition.TransitionManager
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.animation.PathInterpolator
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import androidx.core.content.edit
import androidx.core.graphics.ColorUtils
import androidx.core.view.children
import androidx.core.view.doOnPreDraw
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import org.json.JSONObject

/**
 * MOB-23 (mockup 28): the small window to write a task or a note in, over whatever is on screen. It is
 * Android's own, not React Native's, so that it is there at once; Flint starts behind it and says what
 * it makes of the text (`QuickReader`). What is written goes into the queue. From the write bar it is
 * the bar itself, which moves to the keyboard and back. Over the lock screen it shows nothing that
 * was written before, and no list's name.
 */
class QuickActivity : Activity(), QuickReader.Window {
  private lateinit var root: View
  private lateinit var field: EditText
  private lateinit var card: GrowingCard
  private lateinit var inside: View
  private lateinit var was: View
  private lateinit var scrim: View
  private lateinit var chips: LinearLayout
  private lateinit var menu: ScrollView
  private lateinit var rows: LinearLayout
  // (Later: Android gives an activity its resources after it is made.)
  private val parts by lazy { QuickMenu(this) }
  private val scope = MainScope()

  private var note = false
  private var list = ""
  private var name = ""
  private var pinned = false
  private var picked = ""
  /** How its `##` was written; with no `picked`: "New list" was chosen. */
  private var pickedAs = ""
  /** The phone was locked as it opened: an older draft waits, unseen, and must not be lost. */
  private var withheld = false
  /** Open over the lock screen, as it was allowed to. */
  private var overLock = false
  private var locked = false
  private var over = false
  /** It was on screen: before that, Android may stop it while the phone wakes or is unlocked. */
  private var seen = false

  private val prefs
    get() = getSharedPreferences("flint-widgets", Context.MODE_PRIVATE)

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    // Its own movement only, not Android's on top of it.
    if (Build.VERSION.SDK_INT >= 34) {
      overrideActivityTransition(OVERRIDE_TRANSITION_OPEN, 0, 0)
      overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0)
    } else {
      @Suppress("DEPRECATION") overridePendingTransition(0, 0)
    }
    locked = getSystemService(KeyguardManager::class.java).isKeyguardLocked
    // (The manifest says yes. Opened on an unlocked phone it may show a draft or a list: never there.)
    overLock = locked && Quick.mayWriteLocked(this)
    setShowWhenLocked(overLock)
    if (locked) setTurnScreenOn(true)
    // It was being closed as Android stopped it: its text is saved or kept already.
    if (state?.getBoolean("over") == true) {
      over = true
      return finishAndRemoveTask()
    }
    window.setDecorFitsSystemWindows(false)
    window.isNavigationBarContrastEnforced = false
    window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    setContentView(R.layout.flint_quick)
    root = findViewById(R.id.flint_quick)
    field = findViewById(R.id.flint_text)
    card = findViewById(R.id.flint_card)
    inside = findViewById(R.id.flint_inside)
    was = findViewById(R.id.flint_was)
    scrim = findViewById(R.id.flint_scrim)
    chips = findViewById(R.id.flint_chips)
    menu = findViewById(R.id.flint_menu)
    rows = findViewById(R.id.flint_menu_rows)
    window.insetsController?.setSystemBarsAppearance(
      0,
      WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
    )
    for (id in listOf(R.id.flint_text, R.id.flint_where))
      findViewById<TextView>(id).typeface = Fonts.get(this, 400)
    findViewById<View>(R.id.flint_as_note).setOnClickListener {
      hideMenu()
      write(!note)
    }
    findViewById<View>(R.id.flint_send).setOnClickListener { save() }
    for ((id, kind) in TOOLS)
      findViewById<View>(id).setOnClickListener { if (open == kind) leaveMenu() else showMenu(kind) }
    // Beside a menu: the menu goes first, then the window.
    scrim.setOnClickListener { back() }
    card.setOnClickListener { if (open != null) leaveMenu() }
    field.setOnEditorActionListener { _, action, event ->
      // (Enter on a real keyboard comes as a key.)
      val enter = action == EditorInfo.IME_NULL && event?.action == KeyEvent.ACTION_DOWN
      if (!note && (action == EditorInfo.IME_ACTION_DONE || enter)) save()
      !note
    }
    field.doAfterTextChanged { changed() }
    if (Build.VERSION.SDK_INT >= 33)
      onBackInvokedDispatcher.registerOnBackInvokedCallback(
        OnBackInvokedDispatcher.PRIORITY_DEFAULT,
      ) { back() }
    take(intent)
    if (state == null) restore()
    else {
      picked = state.getString("picked", "")
      pickedAs = state.getString("pickedAs", "")
      withheld = state.getBoolean("withheld")
      write(state.getBoolean("note"))
    }
    enter(again = state != null)
    if (locked && !overLock) unlock()
    QuickReader.open(this, scope, this)
  }

  @Deprecated("Android 12 has no other")
  override fun onBackPressed() = back()

  private fun back() = if (open != null) leaveMenu() else close()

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
    state.putString("picked", picked)
    state.putString("pickedAs", pickedAs)
    state.putBoolean("withheld", withheld)
    state.putBoolean("over", over)
  }

  override fun onDestroy() {
    QuickReader.close(this)
    scope.cancel()
    showBar()
    super.onDestroy()
  }

  private fun isLocked() = getSystemService(KeyguardManager::class.java).isKeyguardLocked

  private fun unlock() =
    getSystemService(KeyguardManager::class.java)
      .requestDismissKeyguard(
        this,
        object : KeyguardManager.KeyguardDismissCallback() {
          override fun onDismissSucceeded() = unlocked()

          // (There was nothing to unlock any more.)
          override fun onDismissError() = if (isLocked()) onDismissCancelled() else unlocked()

          override fun onDismissCancelled() {
            // Where nothing may be written without it, there is nothing more to do.
            if (!overLock && locked && !over) {
              over = true
              finishAndRemoveTask()
            }
          }
        },
      )

  /** Here, or in another way: with a finger on the button, or by a watch. */
  private fun unlocked() {
    if (!locked || over) return
    locked = false
    setShowWhenLocked(false)
    if (!overLock && field.text.isBlank()) {
      take(intent)
      restore()
    }
    readChoices()
    shownMenu = ""
    if (open != null) drawMenu()
    say()
    ask()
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
    // A little to the right, or the cursor would stand in its first letter.
    val hint = SpannableString(if (asNote) "Write it down" else "What needs doing?")
    val aside = LeadingMarginSpan.Standard(parts.px(3))
    hint.setSpan(aside, 0, hint.length, Spanned.SPAN_INCLUSIVE_EXCLUSIVE)
    field.hint = hint
    findViewById<View>(R.id.flint_as_note).contentDescription =
      if (asNote) "Write a task instead" else "Write a note instead"
    findViewById<ImageView>(R.id.flint_as_note_icon).apply {
      setBackgroundResource(if (asNote) R.drawable.flint_tool_on else 0)
      tint(asNote)
    }
    findViewById<View>(R.id.flint_tools).isVisible = !asNote
    findViewById<TextView>(R.id.flint_where).textAlignment =
      if (asNote) View.TEXT_ALIGNMENT_VIEW_START else View.TEXT_ALIGNMENT_VIEW_END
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
    getSystemService(InputMethodManager::class.java).restartInput(field)
    if (at >= 0) field.setSelection(at)
    if (asNote) reading = null
    say()
    ask()
  }

  private fun ImageView.tint(on: Boolean) {
    val color = getColor(if (on) R.color.flint_highlight else R.color.flint_secondary)
    imageTintList = ColorStateList.valueOf(color)
  }

  // ── What Flint makes of it ──

  private var reading: JSONObject? = null
  private var choices: List<JSONObject> = emptyList()

  private fun ask() =
    QuickReader.ask(
      JSONObject()
        .put("text", field.text.toString())
        .put("note", note)
        .put("picked", picked)
        .put("pickedAs", pickedAs)
        .put("locked", locked),
    )

  override fun onReader() {
    readChoices()
    ask()
  }

  override fun onReading(reading: JSONObject) {
    if (over || note) return
    this.reading = reading
    say()
    followText()
  }

  /** The reading of the text as it is now; an older one only still shows. */
  private fun current(): JSONObject? =
    reading?.takeIf { it.getString("text") == field.text.toString() }

  /** From what the widgets have: there before Flint is. Never on a locked phone. */
  private fun readChoices() {
    val all = if (locked) null else Widgets.snapshot(this)?.optJSONArray("choices")
    choices = if (all == null) emptyList() else (0 until all.length()).map(all::getJSONObject)
  }

  private fun changed() {
    // One line until the text needs a second; from the third on it scrolls in there.
    val lines = field.lineCount.coerceIn(1, 2)
    if (lines != shownLines) {
      shownLines = lines
      settle()
    }
    if (field.text.isBlank()) {
      picked = ""
      pickedAs = ""
      reading = null
      say()
    }
    ask()
    followText()
  }

  private var shownLines = 1
  private var shownChips = ""

  /** The chips, and where it goes. */
  private fun say() {
    val said = reading
    val priority = said?.optString("priority").orEmpty().takeIf { it in STRIPES }.orEmpty()
    val to = said?.optJSONObject("list")
    val reminder = said?.optString("reminder").orEmpty()
    val now = listOf(priority, to?.toString().orEmpty(), reminder).joinToString("|")
    findViewById<TextView>(R.id.flint_where).text =
      when {
        note -> "to Notes"
        to != null -> ""
        else -> "to ${name.ifEmpty { "Inbox" }}"
      }
    tools(priority != "", to != null, reminder != "")
    if (now == shownChips) return
    shownChips = now
    val before = chips.children.associateBy { it.tag as String }
    val wanted = mutableListOf<View>()
    fun chip(tag: String, mark: () -> View, label: String, kind: String) {
      wanted +=
        before[tag]
          ?: parts.chip(mark(), label) { showMenu(kind) }.apply {
            this.tag = tag
            alpha = 0f
            scaleX = 0.92f
            scaleY = 0.92f
            animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(SHORT).start()
          }
    }
    if (priority != "")
      chip(
        "p$priority",
        { parts.stripe(priority, 14) },
        priority.replaceFirstChar(Char::uppercase),
        PRIORITY,
      )
    if (to != null) {
      val kind = to.getString("kind")
      val called = to.getString("name")
      chip(
        "l$to",
        {
          if (to.getString("letter") != "")
            parts.letter(to.getString("letter"), to.getString("space"))
          else parts.icon(LIST_ICONS[kind] ?: R.drawable.flint_i_lists, 13, R.color.flint_primary)
        },
        if (kind == "new") "New list $called" else called,
        LIST,
      )
    }
    if (reminder != "")
      chip(
        "r$reminder",
        { parts.icon(R.drawable.flint_i_bell, 13, R.color.flint_primary) },
        reminder,
        REMINDER,
      )
    chips.removeAllViews()
    wanted.forEach(chips::addView)
    val line = findViewById<View>(R.id.flint_chips_line)
    if (line.isVisible != wanted.isNotEmpty()) {
      settle()
      line.isVisible = wanted.isNotEmpty()
    }
  }

  private fun tools(priority: Boolean, list: Boolean, reminder: Boolean) {
    val set = mapOf(PRIORITY to priority, LIST to list, REMINDER to reminder)
    for ((id, kind) in TOOLS) {
      val lit = open == kind || open == TIME && kind == REMINDER
      findViewById<ImageView>(id).apply {
        setBackgroundResource(if (lit) R.drawable.flint_tool_on else R.drawable.flint_press)
        tint(lit || set[kind] == true)
        isSelected = lit
      }
    }
  }

  // ── Typing and picking ──

  /** What is being typed at the end of the first line, and whose menu that is. */
  private fun half(): Pair<String, String>? {
    if (note) return null
    val line = field.text.toString().substringBefore('\n')
    if (field.selectionEnd < line.length) return null
    LIST_HALF.find(line)?.let { return LIST to it.groupValues[1] }
    PRIORITY_HALF.find(line)?.let {
      val typed = it.groupValues[1].lowercase()
      return if (typed in WHOLE) null else PRIORITY to typed
    }
    TIME_HALF.find(line)?.let { return REMINDER to it.groupValues[1] }
    return null
  }

  /** As the app's pickers do (CAP-11): the shorthand typing would give; null only takes it away. */
  private fun put(kind: String, sign: String?, byTyping: Boolean) {
    val text = field.text.toString()
    var line = text.substringBefore('\n')
    val rest = text.substring(line.length)
    val half = half()
    val tokens = current()?.optJSONArray("tokens")
    val own = "##$pickedAs"
    if (tokens != null)
      (0 until tokens.length())
        .map(tokens::getJSONObject)
        .filter { it.getString("kind") == kind && it.getInt("end") <= line.length }
        .sortedByDescending { it.getInt("start") }
        .forEach { line = line.without(it.getInt("start"), it.getInt("end")) }
    else if (kind == LIST && pickedAs != "" && own in line)
      line = line.lastIndexOf(own).let { line.without(it, it + own.length) }
    else SIGNS[kind]?.find(line)?.let { line = line.without(it.range.first, it.range.last + 1) }
    // What was only begun (`##`, `@to`) goes as well; a word with a sign before it (`@alex`) stays.
    if (half?.first == kind && (byTyping || kind == LIST || half.second == "")) line = line.replace(HALVES.getValue(kind), "")
    if (sign != null) line = if (line.isBlank()) "$sign " else "${line.trimEnd()} $sign "
    field.setText(line + rest)
    field.setSelection(line.length)
  }

  private fun String.without(start: Int, end: Int): String {
    val after = substring(end)
    return substring(0, start) + if (after.firstOrNull()?.isWhitespace() == true) after.drop(1) else after
  }

  // ── The menus ──

  private var open: String? = null
  /** It came by typing its sign, and goes with it. */
  private var typed = false
  /** It came by typing, and what was typed gives way to the choice; also in the time it leads to. */
  private var begun = false
  /** Closed by hand: it stays away until another sign is typed. */
  private var away = ""
  private var shownMenu = ""

  private fun showMenu(kind: String) {
    if (kind == LIST) readChoices()
    typed = false
    begun = false
    open = kind
    drawMenu()
    say()
  }

  private fun leaveMenu() {
    away = half()?.first ?: ""
    hideMenu()
  }

  private fun hideMenu() {
    if (open == null) return
    open = null
    typed = false
    shownMenu = ""
    menu.animate().cancel()
    menu.animate().alpha(0f).translationYBy(parts.px(6).toFloat()).setDuration(120)
      .withEndAction { if (open == null) menu.isVisible = false }
      .start()
    say()
  }

  /** Typing `!`, `@` or `##` opens its menu and narrows it. */
  private fun followText() {
    val half = half()
    if (half == null) away = ""
    val kind = half?.first
    if (kind != null && away != kind && away != ANY && !isWord(half)) {
      if (open != kind || !typed) {
        if (kind == LIST) readChoices()
        open = kind
        typed = true
        begun = true
        say()
      }
    } else if (typed) return hideMenu()
    if (open != null && open != TIME) drawMenu()
  }

  /** `@alex` is no time: nothing to choose there. */
  private fun isWord(half: Pair<String, String>): Boolean {
    val (kind, word) = half
    if (kind != REMINDER || word.length < 3 || word.any { !it.isLetter() }) return false
    return DAYS.none { it.startsWith(word.lowercase()) }
  }

  private fun drawMenu() {
    val kind = open ?: return
    val half = half()?.takeIf { it.first == kind }?.second
    val said = current()
    val content = listOf(kind, half, said?.toString(), choices.size, locked).joinToString("|")
    if (content == shownMenu) return place()
    shownMenu = content
    rows.removeAllViews()
    when (kind) {
      PRIORITY -> priorities(half, said)
      LIST -> lists(half, said)
      REMINDER -> reminders(half, said)
      TIME -> parts.time(LocalDate.now(), 15, 0) { pick(REMINDER, it) }.forEach(rows::addView)
    }
    menu.scrollTo(0, 0)
    val fresh = !menu.isVisible
    if (fresh) {
      menu.alpha = 0f
      menu.scaleX = 0.97f
      menu.scaleY = 0.97f
    }
    menu.isVisible = true
    place()
    // (On its way in or out, it goes on from where it is: typing on must not make it blink.)
    if (!fresh && menu.alpha == 1f) return
    menu.animate().cancel()
    menu.pivotX = parts.px(40).toFloat()
    menu.pivotY = menu.layoutParams.height.toFloat()
    menu.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(SHORT).start()
  }

  private fun pick(kind: String, sign: String?) {
    val byTyping = begun
    hideMenu()
    put(kind, sign, byTyping)
  }

  /** Which list its `##` is, now that it is in the text. */
  private fun means(id: String, token: String) {
    picked = id
    pickedAs = token
    ask()
  }

  private fun priorities(half: String?, said: JSONObject?) {
    val now = said?.optString("priority").orEmpty().takeIf { it in STRIPES }
    STRIPES.filter { it.startsWith(half ?: "") }.forEachIndexed { index, each ->
      val best = if (now != null) now == each else !half.isNullOrEmpty() && index == 0
      val sign = "!${each.first()}"
      val label = each.replaceFirstChar(Char::uppercase)
      rows.addView(parts.row(parts.stripe(each), label, sign, best) { pick(PRIORITY, sign) })
    }
    if (rows.childCount == 0) rows.addView(parts.sentence("!h is high, !m medium, !l low."))
    if (now != null) none("No priority", PRIORITY)
  }

  private fun none(label: String, kind: String) {
    rows.addView(parts.line())
    rows.addView(
      parts.row(parts.icon(R.drawable.flint_i_close), label, "", false) {
        if (kind == LIST) {
          picked = ""
          pickedAs = ""
        }
        pick(kind, null)
      },
    )
  }

  private fun lists(half: String?, said: JSONObject?) {
    if (locked) {
      rows.addView(
        parts.sentence(
          "Your lists stay hidden while the phone is locked. Type ## and a name: " +
            "Flint finds it once it is saved.",
        ),
      )
      rows.addView(
        parts.row(parts.icon(R.drawable.flint_i_lock), "Unlock to see them", "", false) {
          unlock()
        },
      )
      return
    }
    val wanted = half.orEmpty().lowercase()
    // The very name first (it is the one that is used), then what starts with it, then the rest.
    fun rank(list: JSONObject): Int {
      val token = list.getString("token").lowercase()
      return when {
        token == wanted -> 0
        token.startsWith(wanted) -> 1
        token.contains(wanted) -> 2
        else -> 3
      }
    }
    val found = choices.filter { rank(it) < 3 }.sortedBy(::rank)
    val to = said?.optJSONObject("list")
    for (list in found) {
      val letter = list.getString("letter")
      val inbox = list.getString("id") == "inbox"
      val best =
        to != null &&
          to.getString("kind") != "new" &&
          to.getString("name") == list.getString("name") &&
          to.getString("space") == list.getString("space")
      rows.addView(
        parts.row(
          if (letter != "") parts.letter(letter, list.getString("space"))
          else parts.icon(if (inbox) R.drawable.flint_i_inbox else R.drawable.flint_i_lists),
          list.getString("name"),
          list.getInt("open").toString(),
          best,
        ) {
          val token = list.getString("token")
          pick(LIST, "##$token")
          means(list.getString("id"), token)
        },
      )
    }
    if (wanted != "" && found.none { rank(it) == 0 }) {
      if (found.isNotEmpty()) rows.addView(parts.line())
      rows.addView(
        parts.row(parts.icon(R.drawable.flint_i_plus), "New list $half", "", found.isEmpty()) {
          pick(LIST, "##$half")
          means("", half.orEmpty())
        },
      )
    }
    if (rows.childCount == 0) rows.addView(parts.sentence("Open Flint once, then your lists show here."))
    if (half == null && to != null) none("Back to ${name.ifEmpty { "Inbox" }}", LIST)
  }

  private fun reminders(half: String?, said: JSONObject?) {
    val now = LocalTime.now()
    val clock = DateTimeFormatter.ofPattern("HH:mm")
    val read = said?.optString("reminder").orEmpty()
    fun row(label: String, end: String, sign: String) =
      rows.addView(
        parts.row(parts.icon(R.drawable.flint_i_clock), label, end, false) { pick(REMINDER, sign) },
      )
    if (!half.isNullOrEmpty() && read != "") {
      rows.addView(
        parts.row(parts.icon(R.drawable.flint_i_bell), read, "as typed", true) {
          hideMenu()
          field.append(" ")
        },
      )
      rows.addView(parts.line())
    }
    row("In 10 min", now.plusMinutes(10).format(clock), "@10m")
    row("In 1 hour", now.plusHours(1).format(clock), "@1h")
    if (now.hour < 17) row("This evening", "18:00", "@18:00")
    row("Tomorrow", "10:00", "@tomorrow 10:00")
    rows.addView(parts.line())
    rows.addView(
      parts.row(parts.icon(R.drawable.flint_i_bell), "Pick a time…", "", false) {
        open = TIME
        typed = false
        drawMenu()
      },
    )
    if (half == null && read != "") none("No reminder", REMINDER)
  }

  // ── Saving, and what was only begun ──

  private fun save() {
    val text = field.text.toString()
    if (over || text.isBlank()) return
    if (!Outbox.write(this, text, note, list, pinned, picked, pickedAs)) {
      Toast.makeText(this, "That couldn’t be saved. The phone may be full.", Toast.LENGTH_LONG).show()
      return
    }
    over = true
    FlintRun.now(this)
    val to = current()?.optJSONObject("list")?.getString("name") ?: name.ifEmpty { "Inbox" }
    val said = if (locked) "Saved" else if (note) "Saved to Notes" else "Saved to $to"
    Toast.makeText(this, said, Toast.LENGTH_SHORT).show()
    leave()
  }

  /** Closed without saving: what was written is there again next time, for a day. */
  private fun close() {
    if (over) return
    keep()
    over = true
    leave()
  }

  private fun keep() {
    val text = field.text.toString()
    if (withheld && text.isBlank()) return
    // One written before that this window didn't show stays, above this one.
    val before = if (withheld) draft() else ""
    val both = listOf(before, text).filter { it.isNotBlank() }.joinToString("\n")
    prefs.edit(commit = true) {
      putString(DRAFT, both)
      putBoolean(DRAFT_NOTE, if (before != "") prefs.getBoolean(DRAFT_NOTE, false) else note)
      // (What was picked belongs to the first line.)
      if (before == "") {
        putString(DRAFT_PICKED, picked)
        putString(DRAFT_AS, pickedAs)
      }
      putLong(DRAFT_AT, System.currentTimeMillis())
    }
  }

  /** What was begun and not saved, for a day. */
  private fun draft(): String {
    val fresh = System.currentTimeMillis() - prefs.getLong(DRAFT_AT, 0) < 24 * 60 * 60_000L
    return if (fresh) prefs.getString(DRAFT, "") ?: "" else ""
  }

  private fun restore() {
    // Not on the lock screen: anyone could read it there.
    withheld = locked
    if (locked) return
    val text = draft()
    val mine = prefs.getString(DRAFT_PICKED, "") ?: ""
    val mineAs = prefs.getString(DRAFT_AS, "") ?: ""
    prefs.edit(commit = true) {
      for (key in listOf(DRAFT, DRAFT_PICKED, DRAFT_AS)) remove(key)
    }
    if (text.isBlank()) return
    // Its menus stay closed: nothing is being typed.
    away = ANY
    field.setText(text)
    field.setSelection(text.length)
    means(mine, mineAs)
    if (prefs.getBoolean(DRAFT_NOTE, false)) write(true)
  }

  override fun onWindowFocusChanged(focus: Boolean) {
    super.onWindowFocusChanged(focus)
    if (!focus) return
    seen = true
    if (locked && !isLocked()) unlocked()
  }

  override fun onStop() {
    super.onStop()
    showBar()
    if (isChangingConfigurations) return
    // (Nobody sees the rest of its movement.)
    if (over) return finishAndRemoveTask()
    if (!seen) return
    // Another app, or the screen went off.
    over = true
    keep()
    finishAndRemoveTask()
  }

  // ── Motion (docs/03 §5): it never holds up a key ──

  /** The write bar on the home screen it comes from, in the window's own measure. */
  private var bar: RectF? = null
  private var hidden = 0
  /** How large the home screen draws it. */
  private var drawnAt = 1f
  /** 0: the bar; 1: the window. */
  private var grown = 1f
  /** How far up from the bottom, for the keyboard. */
  private var lift = 0f
  /** The keyboard is still coming up. */
  private var coming = true
  private var lifting: ValueAnimator? = null
  private var growing: ValueAnimator? = null
  private var following: ValueAnimator? = null

  /** What of the bar was tapped tells where all of it is: the note's button ends 54 from its right. */
  private fun barOf(intent: Intent): RectF? {
    // (Another app may only say that it is to open.)
    val own = intent.component?.className == QuickActivity::class.java.name
    val widget = intent.getIntExtra("bar", 0)
    if (locked || !own || widget == 0) return null
    val tapped = intent.sourceBounds ?: return null
    if (tapped.isEmpty) return null
    // Android gives where it is as drawn, but how large it is as if it weren't drawn smaller.
    val size = Widgets.drawnAt(this, widget)
    drawnAt = size
    val left = tapped.left.toFloat()
    val top = tapped.top.toFloat()
    if (!intent.getBooleanExtra("note", false))
      return RectF(left, top, left + tapped.width() * size, top + tapped.height() * size)
    val right = left + (tapped.width() + parts.px(54)) * size
    val half = parts.px(30) * size
    val middle = top + tapped.height() * size / 2
    val wide = resources.displayMetrics.widthPixels
    return RectF(wide - right, middle - half, right, middle + half)
  }

  /** A real keyboard is there, and Android shows none on the screen beside it. */
  private fun realKeyboard(): Boolean {
    val there = resources.configuration.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO
    // (Android's own name for "Show on-screen keyboard"; not there to read: as if it were off.)
    val both =
      runCatching { Settings.Secure.getInt(contentResolver, "show_ime_with_hard_keyboard", 0) }
    return there && both.getOrDefault(0) == 0
  }

  private fun enter(again: Boolean) {
    root.setOnApplyWindowInsetsListener { _, insets ->
      follow(insets)
      WindowInsets.CONSUMED
    }
    // No keyboard came: a real one is there, or it was closed at once.
    root.postDelayed({
      coming = false
      root.rootWindowInsets?.let(::follow)
    }, if (realKeyboard()) 0 else 2_500)
    field.requestFocus()
    val from = if (again) null else barOf(intent)
    bar = from
    if (from == null) {
      scrim.animate().alpha(1f).setDuration(MOVE).start()
      if (again) return
      card.alpha = 0f
      inside.translationY = 0f
      rise(from = 1f, to = 0f) {}
      return
    }
    grown = 0f
    was.isVisible = true
    was.layoutParams = was.layoutParams.apply { width = (from.width() / drawnAt).toInt() }
    was.pivotX = 0f
    was.pivotY = 0f
    was.scaleX = drawnAt
    was.scaleY = drawnAt
    val slot = findViewById<View>(R.id.flint_slot)
    slot.layoutParams = slot.layoutParams.apply { width = (from.width() / drawnAt).toInt() }
    slot.pivotX = 0f
    slot.pivotY = 0f
    slot.scaleX = drawnAt
    slot.scaleY = drawnAt
    slot.isVisible = true
    // Once its window shows, a home screen puts off every change to its widgets (One UI: 650 ms), and
    // needs only a few ms for one before that. So the bar is sent away at once: the first picture
    // lies exactly over it. Where Flint is only starting, that takes longer, so right before it.
    // Should it come too late all the same, the bar's empty shape stays until then.
    hidden = intent.getIntExtra("bar", 0)
    val gone =
      BarSeen.next(this, 3_000) {
        if (grown < 0.2f) slot.isVisible = false
        else slot.animate().alpha(0f).setDuration(SHORT).start()
      }
    val hide = Widgets.hidingBar(this, hidden, true, gone)
    BarBack.expect(this)
    val early = started
    started = true
    if (early) hide()
    root.doOnPreDraw {
      val at = IntArray(2)
      root.getLocationOnScreen(at)
      from.offset(-at[0].toFloat(), -at[1].toFloat())
      slot.translationX = from.left
      slot.translationY = from.top
      place()
      if (!early && !over) hide()
      root.viewTreeObserver.registerFrameCommitCallback {
        root.post {
          if (over) return@post
          scrim.animate().alpha(1f).setDuration(MOVE).start()
          grow(1f) {}
        }
      }
    }
  }

  private fun follow(insets: WindowInsets) {
    if (over) return
    val ime = insets.getInsets(WindowInsets.Type.ime()).bottom
    val bars = insets.getInsets(WindowInsets.Type.systemBars()).bottom
    // On its way, Android says for a moment that there is none, or one of a few pixels: then where it
    // was last time, so that the window goes there in one movement.
    val there = ime > parts.px(120)
    if (there) prefs.edit { putInt(KEYBOARD, ime) }
    val expected = if (coming) prefs.getInt(KEYBOARD, (root.height * 0.37f).toInt()) else 0
    liftTo(maxOf(if (there) ime else maxOf(ime, expected), bars).toFloat())
  }

  private fun showBar(seen: Uri? = null) {
    if (hidden == 0) return
    Widgets.hideBar(this, hidden, false, seen)
    BarBack.done(this)
    hidden = 0
  }

  private fun leave() {
    hideMenu()
    window.insetsController?.hide(WindowInsets.Type.ime())
    lifting?.cancel()
    val to = bar
    if (to == null || !seen) {
      scrim.animate().alpha(0f).setDuration(MOVE).start()
      rise(from = 0f, to = 1f) { finishAndRemoveTask() }
      return
    }
    was.isVisible = true
    scrim.animate().alpha(0f).setDuration(MOVE).start()
    grow(0f) {
      if (hidden == 0) return@grow finishAndRemoveTask()
      // It lies where the bar is: the bar comes back under it, and then it goes.
      val back =
        BarSeen.next(this, 400) {
          root.postDelayed({
            // (Android moves a window once more as it ends: there is nothing in it by then.)
            root.visibility = View.INVISIBLE
            root.postDelayed({ finishAndRemoveTask() }, 32)
          }, 32)
        }
      showBar(back)
    }
  }

  private fun animate(from: Float, to: Float, long: Long, step: (Float) -> Unit, end: () -> Unit) =
    ValueAnimator.ofFloat(from, to).apply {
      duration = long
      interpolator = EASE
      addUpdateListener { step(it.animatedValue as Float) }
      addListener(
        object : AnimatorListenerAdapter() {
          private var cancelled = false

          override fun onAnimationCancel(animation: Animator) {
            cancelled = true
          }

          override fun onAnimationEnd(animation: Animator) {
            if (!cancelled) end()
          }
        },
      )
      start()
    }

  private fun grow(to: Float, end: () -> Unit) {
    growing?.cancel()
    growing =
      animate(grown, to, MOVE, {
        grown = it
        place()
      }) {
        if (to == 1f) was.isVisible = false
        end()
      }
  }

  private var fallen = 0f
  /** Where the window's top will be once the list's chip is there. */
  private var spared: Int? = null

  /** With no bar to come from: up from a little below, and back. */
  private fun rise(from: Float, to: Float, end: () -> Unit) {
    growing?.cancel()
    growing =
      animate(from, to, MOVE, {
        fallen = it * parts.px(40)
        card.alpha = 1f - it
        place()
      }, end)
  }

  private fun liftTo(next: Float) {
    if (next == lift) return
    lifting?.cancel()
    // Before it shows, or while it grows, there is nothing to see of it.
    if (lift == 0f || grown < 1f) {
      lift = next
      return place()
    }
    lifting =
      animate(lift, next, SHORT, {
        lift = it
        place()
      }) {}
  }

  /** Its height changed: the card follows, the menu with it. */
  private fun settle() {
    if (grown < 1f) return
    TransitionManager.beginDelayedTransition(
      root as ViewGroup,
      ChangeBounds().setDuration(120).excludeTarget(menu, true),
    )
    // (The menu goes along on every frame, and rests where the card does.)
    following?.cancel()
    following = animate(0f, 1f, 180, { place() }) { place() }
  }

  private fun place() {
    val from = bar
    val t = grown
    val top = card.top - lift + fallen
    if (from == null || t == 1f) {
      card.translationX = 0f
      card.translationY = top - card.top
      card.draw(null, parts.px(24).toFloat(), getColor(R.color.flint_float))
      inside.alpha = 1f
    } else {
      fun between(a: Float, b: Float) = a + (b - a) * t
      card.translationX = between(from.left, card.left.toFloat()) - card.left
      card.translationY = between(from.top, top) - card.top
      card.draw(
        between(from.width(), card.width.toFloat()) to between(from.height(), card.height.toFloat()),
        between(from.height() / 2, parts.px(24).toFloat()),
        ColorUtils.blendARGB(getColor(R.color.flint_card), getColor(R.color.flint_float), t),
      )
      inside.alpha = ((t - 0.35f) / 0.65f).coerceIn(0f, 1f)
      was.alpha = (1f - t / 0.55f).coerceIn(0f, 1f)
    }
    val kind = open ?: return
    // A list that is typed gets its chip, a moment later when Flint is only starting: the menu leaves
    // room for it from the start, or its rows would move away from under a finger.
    val line = findViewById<View>(R.id.flint_chips_line)
    if (kind != LIST || !typed || half()?.second.isNullOrEmpty()) spared = null
    else if (!line.isVisible && !card.isLayoutRequested) spared = card.top - parts.px(CHIPS)
    val above = minOf(top, (spared ?: card.top) - lift + fallen)
    // Over the window, never over the clock; longer, it scrolls.
    val room = above - parts.px(8) - parts.px(44)
    rows.measure(
      View.MeasureSpec.makeMeasureSpec(parts.px(252), View.MeasureSpec.EXACTLY),
      View.MeasureSpec.UNSPECIFIED,
    )
    val high = minOf(rows.measuredHeight, room.toInt().coerceAtLeast(parts.px(96)))
    if (menu.layoutParams.height != high)
      menu.layoutParams = menu.layoutParams.apply { height = high }
    menu.translationY = -(root.height - above) - parts.px(8)
    val left = mapOf(PRIORITY to 12, LIST to 44).getOrDefault(kind, 92)
    val most = root.width - parts.px(252 + 12)
    menu.translationX = minOf(parts.px(left), most).toFloat()
  }

  private companion object {
    /** One was open before, since Flint was started. */
    var started = false

    const val DRAFT = "draft"
    const val DRAFT_NOTE = "draft-note"
    const val DRAFT_AT = "draft-at"
    const val DRAFT_PICKED = "draft-picked"
    const val DRAFT_AS = "draft-picked-as"
    const val KEYBOARD = "keyboard-height"

    /** The chips' line in flint_quick.xml, its padding too. */
    const val CHIPS = 52
    const val SHORT = 150L
    const val MOVE = 260L
    val EASE = PathInterpolator(0.2f, 0.9f, 0.3f, 1f)

    const val PRIORITY = "priority"
    const val LIST = "list"
    const val REMINDER = "reminder"
    const val TIME = "time"
    const val ANY = "any"
    val TOOLS =
      listOf(
        R.id.flint_flag to PRIORITY,
        R.id.flint_hash to LIST,
        R.id.flint_bell_tool to REMINDER,
      )
    val STRIPES = listOf("high", "medium", "low")
    val LIST_ICONS =
      mapOf(
        "inbox" to R.drawable.flint_i_inbox,
        "new" to R.drawable.flint_i_plus,
        "typed" to R.drawable.flint_i_hash,
      )
    val WHOLE = setOf("h", "high", "m", "med", "medium", "l", "low")
    val DAYS =
      listOf("today", "tomorrow", "tonight", "monday", "tuesday", "wednesday", "thursday", "friday") +
        listOf("saturday", "sunday", "next", "noon", "morning", "evening")
    val LIST_HALF = Regex("""(?:^|\s)##([\p{L}\p{N}_.-]*)$""")
    val PRIORITY_HALF = Regex("""(?:^|\s)!([a-zA-Z]*)$""")
    val TIME_HALF = Regex("""(?:^|\s)@(\S*)$""")
    val HALVES =
      mapOf(
        LIST to Regex("""##[\p{L}\p{N}_.-]*$"""),
        PRIORITY to Regex("""![a-zA-Z]*$"""),
        REMINDER to Regex("""@\S*$"""),
      )
    /** Before Flint answers, what can be told without it. */
    val SIGNS =
      mapOf(
        LIST to Regex("""(?<=^|\s)##[\p{L}\p{N}_.-]+"""),
        PRIORITY to Regex("""(?<=^|\s)!(?:high|h|medium|med|m|low|l)(?=\s|$)""", RegexOption.IGNORE_CASE),
      )
  }
}

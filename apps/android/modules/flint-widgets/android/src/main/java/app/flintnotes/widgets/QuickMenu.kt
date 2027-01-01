package app.flintnotes.widgets

import android.app.Activity
import android.content.res.ColorStateList
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.NumberPicker
import android.widget.TextView
import java.time.LocalDate
import java.time.format.TextStyle
import java.util.Locale

/** What the small window's menus and chips are made of (MOB-23, mockup 28). */
class QuickMenu(private val activity: Activity) {
  private val density = activity.resources.displayMetrics.density

  fun px(dp: Number): Int = (dp.toFloat() * density + 0.5f).toInt()

  private fun color(id: Int) = activity.getColor(id)

  fun icon(drawable: Int, size: Int = 16, tint: Int = R.color.flint_secondary): View =
    ImageView(activity).apply {
      setImageResource(drawable)
      imageTintList = ColorStateList.valueOf(color(tint))
      scaleType = ImageView.ScaleType.FIT_CENTER
      layoutParams = LinearLayout.LayoutParams(px(size), px(size))
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

  fun letter(letter: String, space: String): View =
    TextView(activity, null, 0, R.style.FlintLetter).apply {
      text = letter
      contentDescription = space
      layoutParams = LinearLayout.LayoutParams(px(16), px(16))
    }

  /** TASK-03: as strong as it is wide. */
  fun stripe(priority: String, height: Int = 16): View =
    View(activity).apply {
      val (drawable, width) =
        when (priority) {
          "high" -> R.drawable.flint_stripe_high to 4
          "medium" -> R.drawable.flint_stripe_medium to 3
          else -> R.drawable.flint_stripe_low to 2
        }
      setBackgroundResource(drawable)
      layoutParams = LinearLayout.LayoutParams(px(width), px(height))
    }

  fun words(text: String, size: Float, tint: Int, weight: Int = 400): TextView =
    TextView(activity).apply {
      this.text = text
      textSize = size
      typeface = Fonts.get(activity, weight)
      setTextColor(color(tint))
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
      includeFontPadding = false
    }

  fun row(mark: View, label: String, end: String, best: Boolean, onPick: () -> Unit): View =
    LinearLayout(activity).apply {
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = px(48)
      setPadding(px(12), 0, px(12), 0)
      if (best) setBackgroundResource(R.drawable.flint_menu_best)
      foreground = activity.getDrawable(R.drawable.flint_press)
      isFocusable = true
      // Every mark as wide as an icon, so that the words stand under one another.
      addView(
        LinearLayout(activity).apply {
          gravity = Gravity.CENTER
          addView(mark)
        },
        LinearLayout.LayoutParams(px(16), px(20)).apply { marginEnd = px(11) },
      )
      addView(
        words(label, 14.5f, if (best) R.color.flint_highlight else R.color.flint_body),
        LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f),
      )
      if (end != "")
        addView(
          words(end, 12.5f, R.color.flint_muted),
          LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = px(10) },
        )
      setOnClickListener { onPick() }
    }

  fun line(): View =
    View(activity).apply {
      setBackgroundColor(color(R.color.flint_edge_divider))
      layoutParams =
        LinearLayout.LayoutParams(MATCH_PARENT, px(1)).apply {
          setMargins(px(10), px(5), px(10), px(5))
        }
    }

  fun sentence(text: String): View =
    words(text, 12.5f, R.color.flint_muted).apply {
      maxLines = 6
      setLineSpacing(0f, 1.25f)
      setPadding(px(12), px(8), px(12), px(8))
    }

  fun chip(mark: View, label: String, onTap: () -> Unit): View =
    LinearLayout(activity).apply {
      gravity = Gravity.CENTER_VERTICAL
      setPadding(px(11), 0, px(11), 0)
      setBackgroundResource(R.drawable.flint_chip)
      foreground = activity.getDrawable(R.drawable.flint_press)
      addView(mark)
      addView(
        words(label, 13f, R.color.flint_primary).apply { maxWidth = px(190) },
        LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = px(7) },
      )
      layoutParams =
        LinearLayout.LayoutParams(WRAP_CONTENT, px(32)).apply { marginEnd = px(7) }
      setOnClickListener { onTap() }
    }

  /** CAP-11: a day, and wheels for its time. `onSet`: what `@` would be typed for it. */
  fun time(day: LocalDate, hour: Int, minute: Int, onSet: (String) -> Unit): List<View> {
    val today = LocalDate.now()
    val days = (0L..7L).map(today::plusDays)
    var chosen = days.indexOf(day).coerceAtLeast(0)
    val buttons = days.mapIndexed { index, each ->
      words(nameOf(each, index), 13f, R.color.flint_secondary, 500).apply {
        gravity = Gravity.CENTER
        setPadding(px(12), 0, px(12), 0)
        layoutParams = LinearLayout.LayoutParams(WRAP_CONTENT, px(36)).apply { marginEnd = px(6) }
      }
    }
    fun show() =
      buttons.forEachIndexed { index, button ->
        val on = index == chosen
        button.isSelected = on
        button.setBackgroundResource(if (on) R.drawable.flint_day_on else R.drawable.flint_day)
        button.setTextColor(color(if (on) R.color.flint_strong_fg else R.color.flint_secondary))
      }
    buttons.forEachIndexed { index, button ->
      button.setOnClickListener {
        chosen = index
        show()
      }
    }
    show()
    val line = HorizontalScrollView(activity).apply {
      isHorizontalScrollBarEnabled = false
      setPadding(px(5), px(6), px(5), px(6))
      clipToPadding = false
      addView(LinearLayout(activity).apply { buttons.forEach(::addView) })
      post { buttons[chosen].let { smoothScrollTo(it.left - px(40), 0) } }
    }
    val hours = wheel("Hour", 23, hour) { "%02d".format(it) }
    val minutes = wheel("Minute", 11, (minute / 5).coerceIn(0, 11)) { "%02d".format(it * 5) }
    val wheels = LinearLayout(activity).apply {
      gravity = Gravity.CENTER
      addView(hours, LinearLayout.LayoutParams(px(76), px(138)))
      addView(words(":", 20f, R.color.flint_muted))
      addView(minutes, LinearLayout.LayoutParams(px(76), px(138)))
    }
    val set = words("Set the reminder", 14.5f, R.color.flint_strong_fg, 500).apply {
      gravity = Gravity.CENTER
      setBackgroundResource(R.drawable.flint_set)
      layoutParams =
        LinearLayout.LayoutParams(MATCH_PARENT, px(46)).apply {
          setMargins(px(5), px(6), px(5), px(5))
        }
      setOnClickListener {
        // (A number being typed into a wheel counts too.)
        hours.clearFocus()
        minutes.clearFocus()
        val at = "%02d:%02d".format(Locale.ROOT, hours.value, minutes.value * 5)
        onSet("@" + typed(days[chosen], chosen) + at)
      }
    }
    return listOf(line, wheels, set)
  }

  private fun wheel(name: String, last: Int, at: Int, label: (Int) -> String) =
    NumberPicker(activity).apply {
      minValue = 0
      maxValue = last
      displayedValues = Array(last + 1) { label(it) }
      value = at
      wrapSelectorWheel = true
      descendantFocusability = NumberPicker.FOCUS_BLOCK_DESCENDANTS
      textColor = color(R.color.flint_highlight)
      textSize = 21 * activity.resources.displayMetrics.scaledDensity
      selectionDividerHeight = px(1)
      contentDescription = name
    }

  private fun nameOf(day: LocalDate, index: Int): String =
    when (index) {
      0 -> "Today"
      1 -> "Tomorrow"
      else -> day.dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.ENGLISH) + " " + day.dayOfMonth
    }

  /** As short as it can be typed: this weekday's name means today or next week to Flint. */
  private fun typed(day: LocalDate, index: Int): String =
    when (index) {
      0 -> ""
      1 -> "tomorrow "
      7 -> "$day "
      else -> day.dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.ENGLISH).lowercase() + " "
    }

}

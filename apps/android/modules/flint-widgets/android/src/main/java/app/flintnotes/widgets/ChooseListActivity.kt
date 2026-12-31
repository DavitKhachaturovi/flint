package app.flintnotes.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

/** Which list a widget shows (MOB-22): asked when it is added, and again when it is held. */
class ChooseListActivity : Activity() {
  private var widget = AppWidgetManager.INVALID_APPWIDGET_ID

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    widget =
      intent.getIntExtra(
        AppWidgetManager.EXTRA_APPWIDGET_ID,
        AppWidgetManager.INVALID_APPWIDGET_ID,
      )
    // Left without a choice, no widget is added.
    setResult(RESULT_CANCELED, result())
    if (widget == AppWidgetManager.INVALID_APPWIDGET_ID) {
      finish()
      return
    }
    val choices = Widgets.snapshot(this)?.getJSONArray("choices")
    val page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    page.addView(
      TextView(this).apply {
        text = "Which list?"
        textSize = 28f
        typeface = Fonts.get(context, 700)
        setTextColor(getColor(R.color.flint_highlight))
        setPadding(px(20), px(24), px(20), px(14))
        isAccessibilityHeading = true
      },
    )
    if (choices == null)
      page.addView(
        TextView(this).apply {
          text = "Open Flint once, then your lists show here."
          textSize = 15.5f
          typeface = Fonts.get(context, 400)
          setTextColor(getColor(R.color.flint_secondary))
          setPadding(px(20), 0, px(20), 0)
        },
      )
    else for (index in 0 until choices.length()) page.addView(row(choices.getJSONObject(index)))
    val scroll = ScrollView(this).apply { addView(page) }
    scroll.clipToPadding = false
    scroll.setOnApplyWindowInsetsListener { view, insets ->
      val bars = insets.getInsets(WindowInsets.Type.systemBars())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
    setContentView(scroll)
  }

  private fun px(dp: Int): Int = (dp * resources.displayMetrics.density).toInt()

  private fun result() = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)

  private fun row(list: JSONObject): View =
    LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      minimumHeight = px(56)
      setPadding(px(20), 0, px(20), 0)
      setBackgroundResource(R.drawable.flint_press)
      val letter = list.getString("letter")
      if (letter != "")
        addView(
          TextView(context, null, 0, R.style.FlintLetter).apply {
            text = letter
            contentDescription = list.getString("space")
          },
          LinearLayout.LayoutParams(px(16), px(16)).apply { marginEnd = px(10) },
        )
      addView(
        TextView(context).apply {
          text = list.getString("name")
          textSize = 16f
          typeface = Fonts.get(context, 400)
          setTextColor(getColor(R.color.flint_body))
        },
        LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
      )
      addView(
        TextView(context).apply {
          text = list.getInt("open").toString()
          textSize = 13f
          typeface = Fonts.get(context, 400)
          setTextColor(getColor(R.color.flint_muted))
        },
      )
      setOnClickListener {
        Widgets.choose(context, widget, list.getString("id"))
        Widgets.drawAll(context)
        FlintRun.now(context)
        setResult(RESULT_OK, result())
        finish()
      }
    }
}

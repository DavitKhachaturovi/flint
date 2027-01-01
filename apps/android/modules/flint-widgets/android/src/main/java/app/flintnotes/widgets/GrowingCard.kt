package app.flintnotes.widgets

import android.content.Context
import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import android.view.ViewOutlineProvider
import android.widget.FrameLayout

/**
 * The small window's card. It can be drawn as another rectangle than its own, in between the bar on
 * the home screen and the window: what is in it isn't laid out again for that.
 */
class GrowingCard(context: Context, attributes: AttributeSet?) : FrameLayout(context, attributes) {
  private val density = resources.displayMetrics.density
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val ring =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = density
      color = context.getColor(R.color.flint_edge_float)
    }
  private val shape = RectF()
  private val path = Path()
  /** As wide and high as drawn; null: as it is. */
  private var drawn: Pair<Float, Float>? = null
  private var corner = 24 * density

  init {
    setWillNotDraw(false)
    fill.color = context.getColor(R.color.flint_float)
    outlineProvider =
      object : ViewOutlineProvider() {
        override fun getOutline(view: View, outline: Outline) =
          outline.setRoundRect(0, 0, wide().toInt(), high().toInt(), corner)
      }
  }

  private fun wide() = drawn?.first ?: width.toFloat()

  private fun high() = drawn?.second ?: height.toFloat()

  fun draw(size: Pair<Float, Float>?, corner: Float, color: Int) {
    drawn = size
    this.corner = corner
    fill.color = color
    invalidateOutline()
    invalidate()
  }

  override fun onSizeChanged(w: Int, h: Int, oldW: Int, oldH: Int) {
    super.onSizeChanged(w, h, oldW, oldH)
    invalidateOutline()
  }

  override fun draw(canvas: Canvas) {
    shape.set(0f, 0f, wide(), high())
    path.rewind()
    path.addRoundRect(shape, corner, corner, Path.Direction.CW)
    val before = canvas.save()
    canvas.clipPath(path)
    canvas.drawRoundRect(shape, corner, corner, fill)
    super.draw(canvas)
    canvas.restoreToCount(before)
    shape.inset(density / 2, density / 2)
    canvas.drawRoundRect(shape, corner - density / 2, corner - density / 2, ring)
  }
}

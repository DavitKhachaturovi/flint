package app.flintnotes.widgets

import android.content.Context
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily

/** D-60 for the windows Android draws without React Native: Onest, FiraGO for Georgian. */
object Fonts {
  private val NAMES = mapOf(400 to "Onest_400Regular", 500 to "Onest_500Medium", 700 to "Onest_700Bold")
  private val made = mutableMapOf<Int, Typeface>()

  private fun family(context: Context, file: String, weight: Int): FontFamily =
    FontFamily.Builder(
      Font.Builder(context.assets, "fonts/$file").setWeight(weight).build(),
    ).build()

  fun get(context: Context, weight: Int): Typeface =
    made.getOrPut(weight) {
      runCatching {
        Typeface.CustomFallbackBuilder(family(context, "${NAMES[weight]}.ttf", weight))
          .addCustomFallback(family(context, "FiraGO-$weight.ttf", weight))
          .setSystemFallback("sans-serif")
          .build()
      }.getOrDefault(Typeface.DEFAULT)
    }
}

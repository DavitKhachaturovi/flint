package app.flintnotes.system

import android.content.Context
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily
import com.facebook.react.common.assets.ReactFontManager

/**
 * D-60: Onest, with FiraGO for Georgian only, and Geist Mono. React Native can't fall back from one
 * bundled font to another by itself, so each weight is one typeface made of both.
 */
object Fonts {
  private val WEIGHTS =
    mapOf(
      "Onest_400Regular" to 400,
      "Onest_500Medium" to 500,
      "Onest_600SemiBold" to 600,
      "Onest_700Bold" to 700,
    )

  private fun family(context: Context, file: String, weight: Int): FontFamily =
    FontFamily.Builder(
      Font.Builder(context.assets, "fonts/$file").setWeight(weight).build(),
    ).build()

  fun register(context: Context) {
    val fonts = ReactFontManager.getInstance()
    for ((name, weight) in WEIGHTS) {
      fonts.addCustomFont(
        name,
        Typeface.CustomFallbackBuilder(family(context, "$name.ttf", weight))
          .addCustomFallback(family(context, "FiraGO-$weight.ttf", weight))
          .setSystemFallback("sans-serif")
          .build(),
      )
    }
    fonts.addCustomFont(
      "GeistMono_400Regular",
      Typeface.CustomFallbackBuilder(family(context, "GeistMono_400Regular.ttf", 400))
        .addCustomFallback(family(context, "FiraGO-400.ttf", 400))
        .setSystemFallback("monospace")
        .build(),
    )
  }
}

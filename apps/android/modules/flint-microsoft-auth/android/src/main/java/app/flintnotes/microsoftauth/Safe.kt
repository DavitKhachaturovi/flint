package app.flintnotes.microsoftauth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Microsoft's sign-in, encrypted with a key that never leaves Android's Keystore (D-223), in a
 * folder that no backup takes. One that can't be read any more counts as none: Flint asks to sign
 * in again.
 */
internal class Safe(context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "microsoft-sign-in"))

  @Synchronized
  fun write(text: String) {
    val cipher = Cipher.getInstance(KIND)
    cipher.init(Cipher.ENCRYPT_MODE, key() ?: makeKey())
    val sealed = cipher.doFinal(text.toByteArray(Charsets.UTF_8))
    val out = file.startWrite()
    try {
      out.write(cipher.iv.size)
      out.write(cipher.iv)
      out.write(sealed)
      file.finishWrite(out)
    } catch (error: Exception) {
      file.failWrite(out)
      throw error
    }
  }

  @Synchronized
  fun read(): String? {
    val bytes = try {
      file.readFully()
    } catch (_: FileNotFoundException) {
      return null
    }
    val length = bytes.firstOrNull()?.toInt() ?: return null
    if (length !in 1..16 || bytes.size <= 1 + length) return null
    return try {
      val cipher = Cipher.getInstance(KIND)
      cipher.init(Cipher.DECRYPT_MODE, key() ?: return null, GCMParameterSpec(TAG_BITS, bytes, 1, length))
      String(cipher.doFinal(bytes, 1 + length, bytes.size - 1 - length), Charsets.UTF_8)
    } catch (_: GeneralSecurityException) {
      null
    }
  }

  @Synchronized
  fun forget() {
    file.delete()
    store().deleteEntry(ALIAS)
  }

  private fun store(): KeyStore = KeyStore.getInstance(STORE).apply { load(null) }

  private fun key(): SecretKey? = store().getKey(ALIAS, null) as SecretKey?

  private fun makeKey(): SecretKey =
    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
      init(
        KeyGenParameterSpec.Builder(
          ALIAS,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .build()
      )
      generateKey()
    }

  private companion object {
    const val STORE = "AndroidKeyStore"
    const val ALIAS = "flint.microsoft"
    const val KIND = "AES/GCM/NoPadding"
    const val TAG_BITS = 128
  }
}

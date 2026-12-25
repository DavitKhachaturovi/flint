package app.flintnotes.files

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

/**
 * The Flint folder on the phone (docs/04 §8): `Flint/` in the app's private storage. Paths are
 * relative to it and never lead out of it. Expo's own file API neither flushes a file to disk nor
 * replaces one atomically, which DATA-01 needs.
 */
class FlintFilesModule : Module() {
  private val root: File
    get() {
      val context = requireNotNull(appContext.reactContext) { "Flint isn't running" }
      return File(context.filesDir, "Flint")
    }

  private fun at(path: String): File {
    val base = root.canonicalFile
    val file = File(base, path).canonicalFile
    if (file != base && !file.path.startsWith(base.path + File.separator)) {
      throw IOException("outside the Flint folder")
    }
    return file
  }

  /** Text only when it is valid UTF-8 (docs/04 §6); a byte order mark is kept. */
  private fun read(file: File): Map<String, String> {
    if (!file.isFile) return mapOf("kind" to "missing")
    return try {
      val decoder = Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
      mapOf("kind" to "text", "text" to decoder.decode(ByteBuffer.wrap(file.readBytes())).toString())
    } catch (error: CharacterCodingException) {
      mapOf("kind" to "not-utf8")
    } catch (error: IOException) {
      mapOf("kind" to "unreadable")
    }
  }

  override fun definition() = ModuleDefinition {
    Name("FlintFiles")

    AsyncFunction("list") { path: String ->
      (at(path).listFiles() ?: emptyArray()).map {
        mapOf(
          "name" to it.name,
          "directory" to it.isDirectory,
          "modified" to it.lastModified().toDouble(),
        )
      }
    }

    AsyncFunction("read") { path: String -> read(at(path)) }

    /** DATA-01: a temporary file on the same volume, flushed to disk, then renamed over the old one. */
    AsyncFunction("write") { path: String, text: String ->
      val target = at(path)
      val folder = at(".flint/tmp")
      folder.mkdirs()
      target.parentFile?.mkdirs()
      val temporary = File(folder, UUID.randomUUID().toString() + ".tmp")
      try {
        FileOutputStream(temporary).use {
          it.write(text.toByteArray(Charsets.UTF_8))
          it.flush()
          it.fd.sync()
        }
        Files.move(
          temporary.toPath(),
          target.toPath(),
          StandardCopyOption.ATOMIC_MOVE,
          StandardCopyOption.REPLACE_EXISTING,
        )
      } finally {
        temporary.delete()
      }
      Unit
    }

    /** Never over another file: that one would be lost. */
    AsyncFunction("rename") { from: String, to: String ->
      val source = at(from)
      val target = at(to)
      val sameFile = target.exists() && Files.isSameFile(source.toPath(), target.toPath())
      if (target.exists() && !sameFile) throw IOException("a file with that name exists")
      target.parentFile?.mkdirs()
      Files.move(source.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
      Unit
    }

    AsyncFunction("remove") { path: String ->
      val file = at(path)
      if (file.isFile && !file.delete()) throw IOException("could not be deleted")
      Unit
    }
  }
}

package app.flintnotes.files

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.Deflater
import java.util.zip.Inflater

/**
 * The Flint folder on the phone (docs/04 §8): `Flint/` in the app's private storage, and beside it
 * `sync/`, what sync remembers (docs/04 §7). Paths are relative to one of them and never lead out. Expo's own file API neither flushes a file to disk nor
 * replaces one atomically, which DATA-01 needs.
 */
class FlintFilesModule : Module() {
  private fun at(root: String, path: String): File {
    if (root != "Flint" && root != "sync") throw IOException("no such folder")
    val context = requireNotNull(appContext.reactContext) { "Flint isn't running" }
    val base = File(context.filesDir, root).canonicalFile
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

  /** DATA-01: a temporary file on the same volume, flushed to disk, then renamed over the old one. */
  private fun replace(root: String, path: String, content: ByteArray) {
    val target = at(root, path)
    val folder = at(root, ".flint/tmp")
    folder.mkdirs()
    target.parentFile?.mkdirs()
    val temporary = File(folder, UUID.randomUUID().toString() + ".tmp")
    try {
      FileOutputStream(temporary).use {
        it.write(content)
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
  }

  /** Raw deflate, as in a zip. */
  private fun deflate(data: ByteArray): ByteArray {
    val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
    try {
      deflater.setInput(data)
      deflater.finish()
      val out = ByteArrayOutputStream(data.size / 2 + 64)
      val buffer = ByteArray(64 * 1024)
      while (!deflater.finished()) out.write(buffer, 0, deflater.deflate(buffer))
      return out.toByteArray()
    } finally {
      deflater.end()
    }
  }

  /** Never more than `size` bytes: a file made to unpack to gigabytes stops there. */
  private fun inflate(data: ByteArray, size: Int): ByteArray {
    val inflater = Inflater(true)
    try {
      inflater.setInput(data)
      val out = ByteArrayOutputStream(minOf(size, 1024 * 1024))
      val buffer = ByteArray(64 * 1024)
      while (!inflater.finished()) {
        val count = inflater.inflate(buffer)
        if (count == 0 && (inflater.needsInput() || inflater.needsDictionary())) {
          throw IOException("not deflated data")
        }
        if (out.size() + count > size) throw IOException("more than it says")
        out.write(buffer, 0, count)
      }
      return out.toByteArray()
    } finally {
      inflater.end()
    }
  }

  override fun definition() = ModuleDefinition {
    Name("FlintFiles")

    Function("deflate") { data: ByteArray -> deflate(data) }

    Function("inflate") { data: ByteArray, size: Int -> inflate(data, size) }

    Function("sha256") { data: ByteArray ->
      MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
    }

    AsyncFunction("list") { root: String, path: String ->
      val folder = at(root, path)
      // (Null for a folder that is there means that it couldn't be read: never "nothing in it".)
      val files =
        folder.listFiles()
          ?: if (folder.exists()) throw IOException("the folder can't be read") else emptyArray()
      files.map {
        mapOf(
          "name" to it.name,
          "directory" to it.isDirectory,
          "modified" to it.lastModified().toDouble(),
        )
      }
    }

    AsyncFunction("read") { root: String, path: String -> read(at(root, path)) }

    AsyncFunction("write") { root: String, path: String, text: String ->
      replace(root, path, text.toByteArray(Charsets.UTF_8))
    }

    /** Null when it isn't there. */
    AsyncFunction("readBytes") { root: String, path: String ->
      at(root, path).takeIf { it.isFile }?.readBytes()
    }

    AsyncFunction("writeBytes") { root: String, path: String, content: ByteArray ->
      replace(root, path, content)
    }

    AsyncFunction("size") { root: String, path: String ->
      at(root, path).takeIf { it.isFile }?.length()?.toDouble()
    }

    /** Never over another file: that one would be lost. */
    AsyncFunction("rename") { root: String, from: String, to: String ->
      val source = at(root, from)
      val target = at(root, to)
      val sameFile = target.exists() && Files.isSameFile(source.toPath(), target.toPath())
      if (target.exists() && !sameFile) throw IOException("a file with that name exists")
      target.parentFile?.mkdirs()
      Files.move(source.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
      Unit
    }

    AsyncFunction("remove") { root: String, path: String ->
      val file = at(root, path)
      if (file.isFile && !file.delete()) throw IOException("could not be deleted")
      Unit
    }
  }
}

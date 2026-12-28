package app.flintnotes.system

import androidx.core.content.FileProvider

/** Its own class, so it can't clash with another library's FileProvider. */
class AttachmentProvider : FileProvider()

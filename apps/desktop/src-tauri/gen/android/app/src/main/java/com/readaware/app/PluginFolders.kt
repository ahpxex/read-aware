package com.readaware.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import org.json.JSONArray
import org.json.JSONObject
import java.io.FileNotFoundException

/**
 * Folders the reader hands to a plugin (`src/plugin_folders/android.rs`): a
 * document tree from the system's folder picker, with the permission to read
 * and write it kept across restarts. A tree has no paths, so every file is
 * found from the top, name by name.
 *
 * Failures reach Rust as exceptions by class: `FileNotFoundException` and
 * `SecurityException` for a folder that is gone or closed to the app,
 * `NameTaken` for a name something already has.
 */
internal object PluginFolders {
  /** A file by that name is there, or the provider gave another name. */
  class NameTaken(name: String) : Exception(name)

  private const val ACCESS = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
  /** Mirrors `MAX_SCAN` in resource_directories.rs. */
  private const val MAX_SCAN = 5000

  /** The pick under way, 0 for none. It outlives the activity, which the
   *  system may rebuild behind its picker. */
  @Volatile private var pick = 0
  @Volatile private var outcome: String? = null

  fun pickIntent(generation: Int): Intent {
    pick = generation
    outcome = null
    return Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
      .addFlags(ACCESS or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
  }

  fun failed(error: Throwable) = park(JSONObject().put("error", error.toString()))

  fun picked(context: Context, data: Intent?) {
    val tree = data?.data ?: return park(JSONObject())
    try {
      context.contentResolver.takePersistableUriPermission(tree, ACCESS)
      val name = child(context, tree, DocumentsContract.getTreeDocumentId(tree))?.name
      park(JSONObject().put("tree", tree.toString()).put("name", name ?: treeName(tree)))
    } catch (error: Throwable) {
      failed(error)
    }
  }

  private fun park(result: JSONObject) {
    outcome = result.put("generation", pick).toString()
    pick = 0
  }

  /** Hands over (and clears) the outcome, or null while the picker is open. */
  fun takePick(): String? = outcome?.also { outcome = null }

  /** Gives the permission to a tree back to the system. */
  fun giveUp(context: Context, tree: String) =
    context.contentResolver.releasePersistableUriPermission(Uri.parse(tree), ACCESS)

  /** Fails unless the folder is there and open to the app. */
  fun check(context: Context, tree: String) {
    val uri = Uri.parse(tree)
    val held = context.contentResolver.persistedUriPermissions
      .any { it.uri == uri && it.isReadPermission && it.isWritePermission }
    if (!held) throw SecurityException("the permission to $uri is gone")
    child(context, uri, DocumentsContract.getTreeDocumentId(uri)) ?: throw FileNotFoundException(tree)
  }

  /** `{"entries":[{name,directory,size,modifiedAt}],"over":bool}` of one folder below the tree. */
  fun entries(context: Context, tree: String, path: String): String {
    val uri = Uri.parse(tree)
    val folder = find(context, uri, path) ?: throw FileNotFoundException(path)
    val entries = JSONArray()
    val children = children(context, uri, folder.id)
    for (child in children.take(MAX_SCAN)) {
      entries.put(
        JSONObject()
          .put("name", child.name)
          .put("directory", child.directory)
          .put("size", child.size ?: JSONObject.NULL)
          .put("modifiedAt", child.modifiedAt ?: JSONObject.NULL)
      )
    }
    return JSONObject().put("entries", entries).put("over", children.size > MAX_SCAN).toString()
  }

  /** A descriptor to read the file, which the caller closes; -1 where there is none. */
  fun open(context: Context, tree: String, path: String): Int {
    val uri = Uri.parse(tree)
    val file = find(context, uri, path) ?: return -1
    if (file.directory) throw IllegalArgumentException("$path is a folder")
    return descriptor(context, document(uri, file.id), "r")
  }

  /** A descriptor to write the file anew, which the caller closes. A document
   *  cannot be replaced in one step: the caller has every byte ready. */
  fun overwrite(context: Context, tree: String, path: String): Int {
    val uri = Uri.parse(tree)
    val file = find(context, uri, path) ?: throw FileNotFoundException(path)
    return descriptor(context, document(uri, file.id), "wt")
  }

  /** Creates the file, and the folders on the way, and opens it to write. */
  fun create(context: Context, tree: String, path: String): Int {
    val uri = Uri.parse(tree)
    val names = path.split('/')
    var folder = DocumentsContract.getTreeDocumentId(uri)
    for (name in names.dropLast(1)) {
      val next = named(context, uri, folder, name)
      folder = when {
        next == null -> DocumentsContract.getDocumentId(add(context, uri, folder, Document.MIME_TYPE_DIR, name))
        next.directory -> next.id
        else -> throw NameTaken(name)
      }
    }
    if (named(context, uri, folder, names.last()) != null) throw NameTaken(path)
    // An unknown type: a provider adds an extension to the types it knows.
    return descriptor(context, add(context, uri, folder, "application/octet-stream", names.last()), "wt")
  }

  fun remove(context: Context, tree: String, path: String) {
    val uri = Uri.parse(tree)
    val file = find(context, uri, path) ?: throw FileNotFoundException(path)
    if (!DocumentsContract.deleteDocument(context.contentResolver, document(uri, file.id))) {
      throw IllegalStateException("the document provider did not delete $path")
    }
  }

  private class Child(
    val id: String,
    val name: String,
    val directory: Boolean,
    val size: Long?,
    val modifiedAt: Long?,
  )

  private val COLUMNS = arrayOf(
    Document.COLUMN_DOCUMENT_ID,
    Document.COLUMN_DISPLAY_NAME,
    Document.COLUMN_MIME_TYPE,
    Document.COLUMN_SIZE,
    Document.COLUMN_LAST_MODIFIED,
  )

  private fun document(tree: Uri, id: String): Uri = DocumentsContract.buildDocumentUriUsingTree(tree, id)

  private fun query(context: Context, uri: Uri): List<Child> {
    val cursor = context.contentResolver.query(uri, COLUMNS, null, null, null)
      ?: throw FileNotFoundException(uri.toString())
    return cursor.use {
      buildList {
        while (it.moveToNext()) {
          val id = it.getString(0) ?: continue
          val name = it.getString(1) ?: continue
          val directory = it.getString(2) == Document.MIME_TYPE_DIR
          add(
            Child(
              id,
              name,
              directory,
              if (directory || it.isNull(3)) null else it.getLong(3),
              if (directory || it.isNull(4)) null else it.getLong(4),
            )
          )
        }
      }
    }
  }

  private fun child(context: Context, tree: Uri, id: String): Child? = try {
    query(context, document(tree, id)).firstOrNull()
  } catch (_: IllegalArgumentException) {
    // How a provider of files reports a document that is no longer there.
    null
  }

  private fun children(context: Context, tree: Uri, id: String): List<Child> =
    query(context, DocumentsContract.buildChildDocumentsUriUsingTree(tree, id))

  private fun named(context: Context, tree: Uri, folder: String, name: String): Child? =
    children(context, tree, folder).firstOrNull { it.name == name }

  /** What is at `path`, or null; the empty path is the folder itself. */
  private fun find(context: Context, tree: Uri, path: String): Child? {
    var found = child(context, tree, DocumentsContract.getTreeDocumentId(tree))
      ?: throw FileNotFoundException(tree.toString())
    if (path.isEmpty()) return found
    for (name in path.split('/')) {
      if (!found.directory) return null
      found = named(context, tree, found.id, name) ?: return null
    }
    return found
  }

  /** Creates a document by exactly this name; a provider gives a taken one another. */
  private fun add(context: Context, tree: Uri, folder: String, type: String, name: String): Uri {
    val resolver = context.contentResolver
    val created = DocumentsContract.createDocument(resolver, document(tree, folder), type, name)
      ?: throw IllegalStateException("the document provider did not create $name")
    val given = query(context, created).firstOrNull()?.name
    if (given != name) {
      DocumentsContract.deleteDocument(resolver, created)
      throw NameTaken("$name became $given")
    }
    return created
  }

  private fun descriptor(context: Context, uri: Uri, mode: String): Int =
    (context.contentResolver.openFileDescriptor(uri, mode) ?: throw FileNotFoundException(uri.toString())).detachFd()

  /** A tree's own name from its id (`primary:Documents/Vault`), for a provider that tells none. */
  private fun treeName(tree: Uri): String =
    DocumentsContract.getTreeDocumentId(tree).substringAfterLast(':').substringAfterLast('/')
}

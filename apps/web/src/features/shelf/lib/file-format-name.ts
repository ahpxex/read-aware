import type { LibraryBook } from "@/features/library";

/** A book's file format as readers know it; none for a book a plugin supplies, which has no file. */
export function fileFormatName(format: LibraryBook["format"] | undefined): string | undefined {
  return format && format !== "virtual" ? format.toUpperCase() : undefined;
}

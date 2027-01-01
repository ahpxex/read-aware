/** What an export of everything in the app takes along besides the data itself. */
export type DataExportOptions = {
  /** The books' original files and covers: most of the archive's size. */
  bookFiles: boolean;
};

/**
 * An archive of everything the app holds, saved where the user chose in a
 * native dialog. It names the file, never the path: the place is the user's.
 */
export type DataExportReceipt =
  /** The user closed the dialog; nothing was written. */
  | { cancelled: true }
  | {
      cancelled: false;
      fileName: string;
      size: number;
      /** How many records each part of the archive holds, by its name in the archive. */
      counts: Record<string, number>;
      /** Books whose original file is not on this device, so not in the archive. */
      missingBookFiles: number;
    };

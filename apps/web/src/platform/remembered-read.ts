/**
 * A value read once and remembered for the session, unless the read fails:
 * the next ask reads again. A failure remembered would outlive its cause (the
 * store busy for a moment at boot) and fail every later caller.
 */
export function rememberedRead<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= read().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}

export type ReaderImageTransform = { scale: number; rotation: number; panX: number; panY: number };
export type ReaderImageSnapshot = ReaderImageTransform & {
  id: string;
  bookId: string;
  sessionId: string;
  revision: number;
};
export type ReaderImageOpenReceipt =
  | { status: "opened"; snapshot: ReaderImageSnapshot }
  | { status: "not-opened"; reason: "missing" | "external" | "unsupported" };

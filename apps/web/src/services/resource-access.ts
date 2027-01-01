/** Host-owned disclosure authority, never supplied by an actor or inferred from a hash. */
export type ResourceAccess = {
  signal: AbortSignal;
  isAllowed(): boolean;
  dispose(): void;
};

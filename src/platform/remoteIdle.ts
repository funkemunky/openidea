export const DEFAULT_REMOTE_IDLE_MINUTES = 180;
export const MAX_REMOTE_IDLE_MINUTES = 65535;

/** Zero is an explicit Never, not the fallback for malformed or missing settings. */
export function validRemoteIdleMinutes(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_REMOTE_IDLE_MINUTES
    ? value
    : DEFAULT_REMOTE_IDLE_MINUTES;
}

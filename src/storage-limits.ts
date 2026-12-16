// Keep writes to the text index within the existing portable recovery limits.
export const MAX_CIPHER_BYTES = 90 * 1024 * 1024;
// Compact recovery frames leave room for headers inside the 90 MiB capsule.
export const LEGACY_HISTORY_BYTES = 48 * 1024 * 1024;
export const MAX_HISTORY_BACKUP_BYTES = 88 * 1024 * 1024;
export const MAX_STREAM_BYTES = 384 * 1024 * 1024;
// Base64 expansion plus room for the descriptor, IVs, tags and line breaks.
export const MAX_STREAM_FILE = MAX_STREAM_BYTES * 4 / 3 + 16 * 1024 * 1024;
export const MAX_HISTORY_BACKUP_PAGES = 4096;

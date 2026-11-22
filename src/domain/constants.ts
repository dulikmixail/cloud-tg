export const MEBIBYTE = 1024 * 1024;
export const DEFAULT_CHUNK_SIZE = 512 * MEBIBYTE;
// Below Telegram's non-Premium limit, independent of GB/GiB interpretation.
export const MAX_CHUNK_SIZE = 1_900_000_000;
export const MAX_PARTS = 4096;
export const MAX_MANIFEST_SIZE = 2 * MEBIBYTE;
export const MAX_FOLDER_MANIFEST_SIZE = 32 * MEBIBYTE;
export const MEMORY_DOWNLOAD_LIMIT = 128 * MEBIBYTE;
export const MANIFEST_MARKER = '#cloudtg_manifest_v1';
export const PART_MARKER = '#cloudtg_part_v1';
export const FOLDER_MARKER = '#cloudtg_folder_v1';

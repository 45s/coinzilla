export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validate the GitHub-only remote accepted by Harvester archive commands.
 *
 * @param {string} remote
 * @returns {string} The unchanged validated remote.
 * @throws {TypeError} If the value is not a supported HTTPS GitHub repository URL.
 */
export function validateArchiveRemote(remote) {
  if (typeof remote !== "string" || remote.trim() !== remote || remote.length === 0) {
    throw new TypeError("HARVESTER_ARCHIVE_REMOTE must be a non-empty GitHub repository URL.");
  }
  const supportedRemote = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?\/?$/;
  if (!supportedRemote.test(remote)) {
    throw new TypeError("HARVESTER_ARCHIVE_REMOTE must be an HTTPS GitHub repository URL.");
  }
  return remote;
}

/**
 * Format byte counts using the archive CLI's established units and precision.
 *
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Create the deterministic directory name shared by Harvester archive workflows.
 *
 * @param {object} options
 * @param {string} options.createdAt - Canonical UTC ISO timestamp.
 * @param {string} options.archiveId - UUID used to identify the archive.
 * @param {string} [options.suffix] - Optional workflow suffix such as "_debug".
 * @returns {string}
 */
export function createHarvesterArchiveDirectoryName({
  createdAt,
  archiveId,
  suffix = "",
} = {}) {
  if (
    typeof createdAt !== "string"
    || Number.isNaN(Date.parse(createdAt))
    || new Date(createdAt).toISOString() !== createdAt
  ) {
    throw new TypeError("Archive creation time must be a valid UTC ISO timestamp.");
  }
  if (!UUID_PATTERN.test(archiveId ?? "")) {
    throw new TypeError("Archive ID must be a valid UUID.");
  }
  const timestamp = createdAt.replace(/\.\d{3}Z$/, "Z").replaceAll(":", "-");
  return `${timestamp}_${archiveId.slice(0, 8)}${suffix}`;
}

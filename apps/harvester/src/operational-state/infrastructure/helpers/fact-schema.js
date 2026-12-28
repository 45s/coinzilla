export const FORMAT_VERSION = 1
export const DEFAULT_SCHEMA_VERSION = 1
export const MAX_RUNTIME_SESSION_ID_LENGTH = 256
export const MAX_FACT_DATA_BYTES = 64 * 1024
export const MAX_RECORD_BYTES = 128 * 1024
export const SEQUENCE_PATTERN = /^(0|[1-9][0-9]*)$/

export {
  MAX_FACT_ID_LENGTH,
  SHA256_PATTERN,
} from "../../../shared/domain/durable-fact-identity.js"

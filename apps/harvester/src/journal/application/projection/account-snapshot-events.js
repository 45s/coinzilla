import { JournalProjectionError, JOURNAL_PROJECTION_ERROR_CODES } from "../journal-projection-error.js"
import { addDecimal } from "@coinzilla/utils"
import { requireString, requireDecimal } from "./projection-primitives.js"


function normalizeAccountBalances({ balances }) {
  const normalizedBalances = []
  for (const [index, balance] of balances.entries()) {
    const asset = requireString({ value: balance?.asset,
field: `balances[${index}].asset` })
    const free = requireDecimal({ value: balance?.free,
field: `balances[${index}].free` })
    const locked = requireDecimal({ value: balance?.locked,
field: `balances[${index}].locked` })
    const total = requireDecimal({ value: balance?.total,
field: `balances[${index}].total` })
    if (total !== addDecimal({ left: free,
right: locked })) {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: `Account snapshot total does not equal free plus locked for ${asset}`,
    })
    }
    normalizedBalances.push(Object.freeze({ asset,
free,
locked,
total }))
  }
  if (new Set(normalizedBalances.map(({ asset }) => asset)).size !== normalizedBalances.length) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: "Account snapshot contains duplicate asset balances",
    })
  }
  return normalizedBalances
}


function normalizeAuditReasons({ auditReasons }) {
  const normalizedReasons = []
  for (const [index, reason] of auditReasons.entries()) {
    normalizedReasons.push(requireString({ value: reason,
field: `auditReasons[${index}]` }))
  }
  return normalizedReasons
}


function validateAccountSnapshotMetadata({ data, fileName, session }) {
  if (!["PREFLIGHT", "OPENING", "RECOVERY", "CLOSING", "COMMISSION_BASELINE"].includes(data.phase)) {
    throw new TypeError("Account snapshot phase is invalid")
  }
  if (data.phase === "RECOVERY" && !session.started) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: `RECOVERY account snapshot requires a started Journal session ${fileName}`,
    })
  }
  if (data.phase === "PREFLIGHT" && (session.started || session.hasTradingActivity)) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: `PREFLIGHT account snapshot must precede trading activity in Journal session ${fileName}`,
    })
  }
  if (!["COMPLETE", "INCOMPLETE"].includes(data.auditStatus)) {
    throw new TypeError("Account snapshot auditStatus is invalid")
  }
  if (!Number.isSafeInteger(data.sourceTime) || data.sourceTime < 0) {
    throw new TypeError("Account snapshot sourceTime must be a non-negative safe integer")
  }
  if (
    session.lastAccountSnapshotSourceTime !== undefined &&
    data.sourceTime < session.lastAccountSnapshotSourceTime
  ) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: `Account snapshot sourceTime moved backwards within Journal session ${fileName}`,
    })
  }
  session.lastAccountSnapshotSourceTime = data.sourceTime
  if (!Array.isArray(data.balances) || !Array.isArray(data.auditReasons)) {
    throw new TypeError("Account snapshot balances and auditReasons must be arrays")
  }
}


function validateAccountSnapshotAuditStatus({ auditStatus, auditReasons }) {
  if (auditStatus === "COMPLETE" && auditReasons.length > 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: "COMPLETE account snapshot cannot contain audit reasons",
    })
  }
  if (auditStatus === "INCOMPLETE" && auditReasons.length === 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: "INCOMPLETE account snapshot requires audit reasons",
    })
  }
}


export function handleAccountSnapshotEvent({ data, fileName, sequence, session, state }) {
  validateAccountSnapshotMetadata({ data,
fileName,
session })
  const balances = normalizeAccountBalances({ balances: data.balances })
  const auditReasons = normalizeAuditReasons({ auditReasons: data.auditReasons })
  validateAccountSnapshotAuditStatus({ auditStatus: data.auditStatus,
auditReasons })
  state.accountSnapshots.push(Object.freeze({
    fileName,
    sequence,
    phase: data.phase,
    sourceTime: data.sourceTime,
    auditStatus: data.auditStatus,
    balances: Object.freeze(balances),
    auditReasons: Object.freeze(auditReasons),
  }))

  if (data.phase === "CLOSING") {
    if (!session.started || !session.tradingEnabled) {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: "Closing account snapshot requires a started trading-enabled session",
    })
    }
    session.closingSnapshotCount += 1
    if (session.closingSnapshotCount > 1) {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.ACCOUNT_SNAPSHOT_INVALID,
      message: "Journal session contains multiple closing account snapshots",
    })
    }
    session.hasCompleteClosingSnapshot = data.auditStatus === "COMPLETE" && auditReasons.length === 0
  }
}

function getCleanupErrors({ result, fallbackError } = {}) {
  return Array.isArray(result?.errors) && result.errors.length > 0
    ? result.errors
    : [fallbackError]
}

function isProcessLockReleaseConfirmed(result) {
  return result?.ok === true && (
    result?.released === true ||
    (result?.released === false && result?.alreadyReleased === true)
  )
}

function createProviderProcessLockEntries({ providers, locks }) {
  const entries = []
  for (let index = 0; index < providers.length; index += 1) {
    const provider = providers[index]
    entries.push({
      providerInstanceId: provider.providerInstanceId,
      lock: locks[index],
      released: false,
      retained: false,
    })
  }
  return entries
}

function retainProviderProcessLock({ entries, providerInstanceId }) {
  const entry = entries.find((item) => item.providerInstanceId === providerInstanceId)
  if (!entry || entry.released) {
    return {
      ok: false,
      errors: [new Error(`Provider account process lock ${providerInstanceId} cannot be retained`)],
    }
  }
  entry.retained = true
  return {
    ok: true,
    retained: true,
  }
}

async function releaseProviderProcessLock({
  entries,
  providerInstanceId,
  force = false,
}) {
  const entry = entries.find((item) => item.providerInstanceId === providerInstanceId)
  if (!entry) {
    return {
      ok: false,
      errors: [new Error(`Provider account process lock ${providerInstanceId} is not registered`)],
    }
  }
  if (entry.released) {
    return {
      ok: true,
      released: false,
      alreadyReleased: true,
    }
  }
  if (entry.retained && !force) {
    return {
      ok: false,
      retained: true,
      errors: [new Error(`Provider account process lock ${providerInstanceId} is retained until process shutdown cleanup`)],
    }
  }
  try {
    const result = await entry.lock.release()
    if (isProcessLockReleaseConfirmed(result)) {
      entry.released = true
      entry.retained = false
    }
    return result
  } catch (error) {
    return {
      ok: false,
      errors: [error],
    }
  }
}

async function releaseAllProviderProcessLocks({ entries }) {
  const errors = []
  const previouslyRetainedProviderInstanceIds = entries
    .filter((entry) => entry.retained && !entry.released)
    .map(({ providerInstanceId }) => providerInstanceId)
  for (const entry of [...entries].reverse()) {
    if (entry.released) {
      continue
    }
    const result = await releaseProviderProcessLock({
      entries,
      providerInstanceId: entry.providerInstanceId,
      force: true,
    })
    if (!isProcessLockReleaseConfirmed(result)) {
      errors.push(...getCleanupErrors({
        result,
        fallbackError: new Error(`Provider account ${entry.providerInstanceId} process-lock release failed`),
      }))
    }
  }
  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      previouslyRetainedProviderInstanceIds,
    }
  }
  return {
    ok: true,
    released: true,
    previouslyRetainedProviderInstanceIds,
  }
}

export function createProviderProcessLockGroup({ providers, locks }) {
  const entries = createProviderProcessLockEntries({
    providers,
    locks,
  })
  const retainProvider = (providerInstanceId) => retainProviderProcessLock({
    entries,
    providerInstanceId,
  })
  const releaseProvider = (providerInstanceId) => releaseProviderProcessLock({
    entries,
    providerInstanceId,
  })
  const release = () => releaseAllProviderProcessLocks({
    entries,
  })
  const lockMetadata = locks.length === 1
    ? locks[0]
    : {
      lockScopes: locks.map(({ lockScope }) => lockScope),
    }
  return {
    ...lockMetadata,
    retainProvider,
    releaseProvider,
    release,
  }
}

import { startHarvesterMarketServices } from "./service-startup.js"

async function unsubscribeMarketDataEntries(entries) {
  const errors = []
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    const unsubscribe = typeof entry === "function" ? entry : entry?.unsubscribe
    if (typeof unsubscribe !== "function") {
      errors.push(new TypeError("Market-data subscription must expose unsubscribe()"))
      continue
    }
    try {
      await unsubscribe.call(entry)
      entries.splice(index, 1)
    } catch (error) {
      errors.push(error)
    }
  }
  return errors
}

async function stopHarvesterMarketDataSubscriptions({ resources } = {}) {
  resources.userDataState.marketIntakeStopped = true
  const bookErrors = await unsubscribeMarketDataEntries(resources.bookSubscriptions)
  const marketErrors = await unsubscribeMarketDataEntries(resources.subscriptions)
  return [...bookErrors, ...marketErrors]
}

function createHarvesterMarketDataLifecycleStarter({ state, startServices }) {
  return async function start() {
    if (state.stopped) {
      throw new Error("Harvester market-data lifecycle has already stopped")
    }
    if (state.started) {
      return {
        ok: true,
        started: true,
      }
    }
    if (!state.startPromise) {
      state.startPromise = (async () => {
        await startServices()
        state.started = true
        return {
        ok: true,
        started: true,
      }
      })()
    }
    try {
      return await state.startPromise
    } catch (error) {
      state.startPromise = undefined
      throw error
    }
  }
}

function createHarvesterMarketDataLifecycleStopper({ state, resources }) {
  return async function stop() {
    if (state.stopped) {
      return {
        ok: true,
        stopped: true,
      }
    }
    if (state.stopPromise) {
      return state.stopPromise
    }
    state.stopPromise = (async () => {
      if (state.startPromise) {
        try {
          await state.startPromise
        } catch {
          // A failed start may still have registered partial subscriptions.
        }
      }
      const errors = await stopHarvesterMarketDataSubscriptions({ resources })
      if (errors.length > 0) {
        state.stopPromise = undefined
        return {
          ok: false,
          errors,
        }
      }
      state.stopped = true
      return {
        ok: true,
        stopped: true,
      }
    })()
    return state.stopPromise
  }
}

function createHarvesterMarketDataLifecycle({ startup, portfolio, resources, freshness, accountSnapshots } = {}) {
  const state = {
    startPromise: undefined,
    stopPromise: undefined,
    started: false,
    stopped: false,
  }
  const start = createHarvesterMarketDataLifecycleStarter({
    state,
    startServices: () => startHarvesterMarketServices({
      startup,
      portfolio,
      resources,
      freshness,
      accountSnapshots,
    }),
  })
  const stop = createHarvesterMarketDataLifecycleStopper({
    state,
    resources,
  })
  return Object.freeze({
    start,
    stop,
    markStopped: () => {
      state.stopped = true
    },
  })
}

export {
  createHarvesterMarketDataLifecycle,
  createHarvesterMarketDataLifecycleStarter,
  createHarvesterMarketDataLifecycleStopper,
  stopHarvesterMarketDataSubscriptions,
  unsubscribeMarketDataEntries,
}
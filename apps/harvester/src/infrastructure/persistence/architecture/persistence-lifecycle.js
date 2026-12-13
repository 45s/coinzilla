/**
 * Create a persistence-owned resource lifecycle. Registration order is the
 * inverse of close order, so observers drain before their backing databases.
 *
 * @returns {{register: function, closeAll: function, getStatus: function}}
 */
export function createPersistenceLifecycle() {
  const resources = new Map()
  let closePromise

  function register({ name, close } = {}) {
    if (typeof name !== "string" || name.trim() === "" || typeof close !== "function") {
      throw new TypeError("Persistence lifecycle registration requires a name and close function")
    }
    if (resources.has(name)) {
      throw new Error(`Persistence resource "${name}" is already registered`)
    }
    const resource = {
      name,
      close,
      state: "registered",
    }
    resources.set(name, resource)
    return Object.freeze({
      name,
      get state() {
        return resource.state
      },
    })
  }

  async function closeAll() {
    if (closePromise) {
      return closePromise
    }
    closePromise = (async () => {
      const errors = []
      for (const resource of [...resources.values()].reverse()) {
        if (resource.state !== "registered") {
          continue
        }
        resource.state = "closing"
        try {
          const result = await resource.close()
          if (Array.isArray(result) && result.length > 0) {
            resource.state = "failed"
            errors.push(...result)
          } else {
            resource.state = "closed"
          }
        } catch (error) {
          resource.state = "failed"
          errors.push(error)
        }
      }
      return errors
    })()
    return closePromise
  }

  function getStatus() {
    return Object.freeze([...resources.values()].map((resource) => Object.freeze({
      name: resource.name,
      state: resource.state,
    })))
  }

  return Object.freeze({
    register,
    closeAll,
    getStatus,
  })
}

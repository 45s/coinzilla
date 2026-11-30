/**
 * Resolve a MongoDB SRV URI into its validated initial seed list and TXT options.
 *
 * @param {object} options - SRV hostname, service name and injected DNS resolver.
 * @returns {Promise<object>} Discovered seed hosts and connection options.
 */
export async function resolveMongoSrvSeedList() {
  throw new Error("MongoDB SRV DNS discovery is not implemented")
}

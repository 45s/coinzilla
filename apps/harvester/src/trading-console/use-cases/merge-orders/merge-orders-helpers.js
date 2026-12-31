export function failure({ code, message, data, mutationOutcome = "NOT_SENT" } = {}) {
  return {
    ok: false,
    mutationOutcome,
    orderOutcome: "NOT_SENT",
    error: {
      code,
      message,
    },
    ...(data === undefined ? {} : { data }),
  }
}

export function isOpen(order) {
  return order?.status === "OPEN" || order?.status === "PARTIALLY_FILLED"
}

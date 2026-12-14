import { createInterface } from "node:readline"

/**
 * Ask for a one-shot terminal confirmation. Closing stdin is always a decline.
 *
 * @param {{question: string, isApproved: (answer: string) => boolean, stdin: NodeJS.ReadStream, stdout: NodeJS.WriteStream, createInterfaceImpl?: typeof createInterface}} options
 * @returns {Promise<boolean>}
 */
export function askForTerminalConfirmation({
  question,
  isApproved,
  stdin,
  stdout,
  createInterfaceImpl = createInterface,
} = {}) {
  if (typeof question !== "string" || question.length === 0) {
    throw new TypeError("A non-empty confirmation question is required")
  }
  if (typeof isApproved !== "function") {
    throw new TypeError("A confirmation answer predicate is required")
  }
  if (!stdin || !stdout) {
    throw new TypeError("Confirmation requires stdin and stdout streams")
  }
  const readline = createInterfaceImpl({
    input: stdin,
    output: stdout,
  })
  return new Promise((...promiseArguments) => {
    const [resolve, reject] = promiseArguments
    let settled = false
    const finish = (approved) => {
      if (settled) {
        return
      }
      settled = true
      readline.close()
      resolve(approved)
    }
    readline.once("close", () => finish(false))
    readline.question(question, (answer) => {
      try {
        finish(isApproved(answer) === true)
      } catch (error) {
        if (!settled) {
          settled = true
          readline.close()
          reject(error)
        }
      }
    })
  })
}

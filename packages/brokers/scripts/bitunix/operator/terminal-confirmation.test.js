import assert from "node:assert/strict"
import test from "node:test"
import { askForTerminalConfirmation } from "./terminal-confirmation.js"

function createReadlineDouble() {
  let closeHandler
  let answerHandler
  let questionText
  let closed = false
  return {
    readline: {
      once(...parameters) {
        const [event, handler] = parameters
        assert.equal(event, "close", "confirmation prompts must subscribe to readline closure")
        closeHandler = handler
      },
      question(...parameters) {
        const [question, handler] = parameters
        questionText = question
        answerHandler = handler
      },
      close() {
        closed = true
        closeHandler?.()
      },
    },
    answer(value) {
      answerHandler(value)
    },
    closeInput() {
      closeHandler()
    },
    get questionText() {
      return questionText
    },
    get closed() {
      return closed
    },
  }
}

function ask({ readline, isApproved }) {
  return askForTerminalConfirmation({
    question: "Confirm operation? ",
    isApproved,
    stdin: {},
    stdout: {},
    createInterfaceImpl: () => readline.readline,
  })
}

test("returns true only when the injected answer policy approves", async () => {
  const prompt = createReadlineDouble()
  const pending = ask({
    readline: prompt,
    isApproved: (answer) => answer === "y",
  })
  assert.equal(prompt.questionText, "Confirm operation? ", "the confirmation prompt must be shown verbatim")
  prompt.answer("y")
  assert.equal(await pending, true, "an answer approved by the injected policy must confirm the operation")
  assert.equal(prompt.closed, true, "the readline resource must close after a successful answer")
})

test("returns false when the answer is declined or stdin closes", async () => {
  const declined = createReadlineDouble()
  const declinedPending = ask({
    readline: declined,
    isApproved: (answer) => answer === "y",
  })
  declined.answer("no")
  assert.equal(await declinedPending, false, "a declined answer must never authorize the operation")

  const closed = createReadlineDouble()
  const closedPending = ask({
    readline: closed,
    isApproved: (answer) => answer === "",
  })
  closed.closeInput()
  assert.equal(await closedPending, false, "closing stdin must fail closed as a declined confirmation")
})

test("rejects invalid prompt dependencies before creating a readline interface", () => {
  assert.throws(
    () => askForTerminalConfirmation({
      question: "",
      isApproved: () => true,
      stdin: {},
      stdout: {},
    }),
    /question/,
    "confirmation must reject an empty prompt before allocating readline",
  )
  assert.throws(
    () => askForTerminalConfirmation({
      question: "Confirm?",
      isApproved: true,
      stdin: {},
      stdout: {},
    }),
    /predicate/,
    "confirmation must reject a non-function approval policy before allocating readline",
  )
})

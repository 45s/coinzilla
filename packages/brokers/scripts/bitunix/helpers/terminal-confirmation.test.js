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
        assert.equal(event, "close")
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
  assert.equal(prompt.questionText, "Confirm operation? ")
  prompt.answer("y")
  assert.equal(await pending, true)
  assert.equal(prompt.closed, true)
})

test("returns false when the answer is declined or stdin closes", async () => {
  const declined = createReadlineDouble()
  const declinedPending = ask({
    readline: declined,
    isApproved: (answer) => answer === "y",
  })
  declined.answer("no")
  assert.equal(await declinedPending, false)

  const closed = createReadlineDouble()
  const closedPending = ask({
    readline: closed,
    isApproved: (answer) => answer === "",
  })
  closed.closeInput()
  assert.equal(await closedPending, false)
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
  )
  assert.throws(
    () => askForTerminalConfirmation({
      question: "Confirm?",
      isApproved: true,
      stdin: {},
      stdout: {},
    }),
    /predicate/,
  )
})

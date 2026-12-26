import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const appConfigPath = fileURLToPath(new URL("./app-config.js", import.meta.url))

test("infrastructure app config remains independent of Telegram transport configuration", async () => {
  const source = await readFile(appConfigPath, "utf8")
  assert.doesNotMatch(source, /notifications-tg-profiles|TELEGRAM_NOTIFICATION_EVENT_KEYS|validateTelegramNotificationConfig|validateTelegramOperatorControlConfig/, "Application config must not import Telegram profiles, define Telegram event catalogues, or validate transport-specific Telegram configuration.")
})

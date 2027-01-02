import assert from "node:assert/strict"
import test from "node:test"

import {
  OptionalComponentEnvironmentConfigurationError,
  resolveOptionalComponentEnvironmentSwitch,
} from "./resolve-optional-component-environment-switch.js"

test("preserves unset and blank optional component settings", () => {
  assert.equal(resolveOptionalComponentEnvironmentSwitch({
    setting: "FEATURE_ENABLED",
  }), undefined)
  assert.equal(resolveOptionalComponentEnvironmentSwitch({
    env: {},
    setting: "FEATURE_ENABLED",
  }), undefined)
  assert.equal(resolveOptionalComponentEnvironmentSwitch({
    env: { FEATURE_ENABLED: "" },
    setting: "FEATURE_ENABLED",
  }), undefined)
})

test("accepts only exact lowercase boolean component settings", () => {
  assert.equal(resolveOptionalComponentEnvironmentSwitch({
    env: { FEATURE_ENABLED: "true" },
    setting: "FEATURE_ENABLED",
  }), true)
  assert.equal(resolveOptionalComponentEnvironmentSwitch({
    env: { FEATURE_ENABLED: "false" },
    setting: "FEATURE_ENABLED",
  }), false)
})

test("rejects malformed component settings without exposing their value", () => {
  assert.throws(
    () => resolveOptionalComponentEnvironmentSwitch({
      env: { FEATURE_ENABLED: "secret-value" },
      setting: "FEATURE_ENABLED",
    }),
    (error) => {
      assert.ok(error instanceof OptionalComponentEnvironmentConfigurationError)
      assert.equal(error.code, "HARVESTER_COMPONENT_CONFIGURATION_INVALID")
      assert.equal(error.context.setting, "FEATURE_ENABLED")
      assert.equal(error.context.actualType, "string")
      assert.doesNotMatch(error.message, /secret-value/)
      return true
    },
  )
})

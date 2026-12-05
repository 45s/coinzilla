import { scenario as scenario1 } from "../mixed-sell-planning/rs-003-001-the-mixed-sell-adds-the-authorized-legacy-sl/scenario.js"
import { scenario as scenario2 } from "../mixed-sell-planning/rs-003-002-the-mixed-sell-uses-only-the-smaller-authori/scenario.js"
import { scenario as scenario3 } from "../mixed-sell-planning/rs-003-003-exhausted-legacy-inventory-produces-a-recove/scenario.js"
import { scenario as scenario4 } from "../mixed-sell-planning/rs-003-004-verified-spot-availability-below-equal-to-an/scenario.js"
import { scenario as scenario5 } from "../mixed-sell-planning/rs-003-005-verified-spot-allocation-subtracts-every-sha/scenario.js"
import { scenario as scenario6 } from "../mixed-sell-planning/rs-003-006-account-wide-active-sell-reservations-and-sh/scenario.js"
import { scenario as scenario7 } from "../mixed-sell-planning/rs-003-007-cross-market-reservations-and-same-market-cg/scenario.js"
import { scenario as scenario8 } from "../mixed-sell-planning/rs-003-008-one-canonical-sell-fill-is-split-exactly-bet/scenario.js"
import { scenario as scenario9 } from "../mixed-sell-planning/rs-003-009-account-commitments-after-the-snapshot-and-e/scenario.js"
import { scenario as scenario10 } from "../mixed-sell-planning/rs-003-010-a-sell-violating-a-supported-exchange-filter/scenario.js"
import { scenario as scenario11 } from "../mixed-sell-planning/rs-003-011-missing-required-tradingrules-metadata-fails/scenario.js"

export const recoverySellerMixedSellPlanningScenarios = Object.freeze([
  scenario1,
  scenario2,
  scenario3,
  scenario4,
  scenario5,
  scenario6,
  scenario7,
  scenario8,
  scenario9,
  scenario10,
  scenario11,
])

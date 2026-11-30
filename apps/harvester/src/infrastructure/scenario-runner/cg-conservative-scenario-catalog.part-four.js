export const CG_CONSERVATIVE_SCENARIO_DETAILS_PART_FOUR = [
  {
    "id": "CON-RECOVERY-001",
    "title": "A pre-existing BUY fill reconciles the open recovery SELL without reopening BUY admission",
    "category": "recovery-lifecycle",
    "priority": "P0",
    "description": "Exercise a BUY acknowledged before the recovery Position became active, late partial/final BUY fills, recovery SELL cancellation, fill reconciliation, replacement economics, and fail-closed shutdown completion.",
    "tags": [
      "recovery",
      "pre-existing-buy",
      "late-fill",
      "replacement",
      "cancellation-race"
    ],
    "preconditions": [
      "The Conservative pair has an active strategy-owned Position and an acknowledged recovery SELL.",
      "A standing BUY was acknowledged before the recovery Position became active and remains part of its existing order lifecycle; it is not a new BUY intent.",
      "Portfolio, RecoveryLedger, OrderRegistry, and broker fill history agree on accepted execution facts."
    ],
    "initialState": {
      "position": "active recovery position with authoritative quote basis",
      "recoveryLedger": "confirmed net proceeds from any completed SELL fills",
      "activeOrders": [
        {
          "side": "SELL",
          "purpose": "RECOVERY_SELL",
          "status": "OPEN"
        },
        {
          "side": "BUY",
          "purpose": "STANDING_BUY",
          "status": "OPEN",
          "lifecycle": "pre-existing-before-recovery-cycle"
        }
      ]
    },
    "inputEvents": [
      {
        "type": "PRE_EXISTING_BUY_FILL",
        "sequence": 1
      },
      {
        "type": "CANCEL_RECOVERY_SELL",
        "sequence": 2
      },
      {
        "type": "RECONCILE_CANCEL_RACE_FILLS",
        "sequence": 3
      },
      {
        "type": "RECALCULATE_RECOVERY_SELL",
        "sequence": 4
      },
      {
        "type": "RECOVERY_SELL_COMPLETE",
        "sequence": 5
      },
      {
        "type": "RECOVERY_CYCLE_COMPLETION_RECONCILED",
        "sequence": 6
      },
      {
        "type": "NEXT_CYCLE_BUY",
        "sequence": 7
      }
    ],
    "expectedState": {
      "preExistingBuy": "retains its canonical identity and late fills are applied exactly once",
      "buyAdmission": "remains closed while recovery inventory, recovery basis, or an active recovery SELL reservation remains",
      "cancellation": "old recovery SELL is terminal and all raced fills are reconciled before replacement",
      "recoveryBasis": "recalculated from the latest Position.spent and confirmed net SELL proceeds",
      "completion": "cycle reset occurs once only after canonical terminal evidence, fill/commission reconciliation, retained-inventory disposition, and all completion gates pass",
      "nextCycle": "new recovery basis contains only the new cycle's fills; a new BUY is admitted only after full completion and Position/RecoveryLedger basis reset"
    },
    "expectedOrders": [
      {
        "side": "BUY",
        "purpose": "STANDING_BUY",
        "condition": "already acknowledged before the recovery cycle; no new broker submission"
      },
      {
        "side": "SELL",
        "purpose": "RECOVERY_SELL",
        "condition": "replacement is calculated after cancellation and complete fill reconciliation"
      },
      {
        "side": "BUY",
        "purpose": "STANDING_BUY",
        "condition": "new cycle only after full recovery completion and Position/RecoveryLedger basis reset"
      }
    ],
    "expectedAccounting": {
      "portfolio": "base quantity, quote cost, and actual commissions reconcile with canonical fills",
      "recoveryLedger": "confirmed net SELL proceeds are not lost or counted twice",
      "retainedInventory": "keepQuantity and constrained dust remain outside sellable quantity",
      "duplicateFills": "each canonical BUY/SELL fill is applied exactly once"
    },
    "expectedSideEffects": {
      "newBuyBeforeCycleCompletion": false,
      "replacementBeforeTerminalReconciliation": false,
      "duplicateCycleCompletion": false,
      "priorCycleBasisLeakage": false
    },
    "invariants": [
      "A pre-existing BUY remains an existing order lifecycle and does not authorize another BUY.",
      "A late BUY fill invalidates stale recovery SELL coverage.",
      "Cancellation and replacement use canonical order identity.",
      "All fills racing with cancellation are reconciled exactly once before replacement.",
      "The recovery SELL is not replaced from stale or incomplete inventory.",
      "Failure to stage Portfolio and RecoveryLedger completion leaves both authoritative projections unchanged.",
      "A completed prior cycle cannot contaminate the next cycle's quote basis.",
      "No new BUY is admitted until recovery completion and Position/RecoveryLedger basis reset."
    ],
    "relatedRequirements": [
      "CON-SPEC-3.1",
      "CON-SPEC-3.6",
      "CON-SPEC-3.8",
      "CON-SPEC-5.1",
      "CON-SPEC-5.2",
      "CON-SPEC-5.3",
      "CON-SPEC-5.4",
      "CON-SPEC-6.1",
      "CON-SPEC-6.2",
      "CON-SPEC-6.3"
    ],
    "relatedCriticalBehaviors": [
      "PORTFOLIO_RECOVERY_LEDGER_ALIGNMENT",
      "BROKER_HISTORY_RECONCILIATION",
      "RECOVERY_SELL_ECONOMICS",
      "CANCELLATION_UNKNOWN_OUTCOMES",
      "STRATEGY_BUY_SELL_SAFETY_GATES"
    ],
    "coverageStatus": "TEST-MAPPED",
    "coverageReason": "Pre-existing BUY, cancellation-race, recovery accounting, strategy admission, final submission-gate, and replay tests are mapped; exact-head verification is pending."
  },
  {
    "id": "CON-RUNTIME-001",
    "title": "Coordinator startup, account readiness, reconnect, and shutdown preserve Conservative ownership",
    "category": "runtime-coordinator-integration",
    "priority": "P1",
    "description": "Cover startup account reconciliation, user-data disconnect recovery, multi-market account commitments, closing-account open-order audit, and lifecycle coordination.",
    "tags": [
      "runtime",
      "coordinator",
      "startup",
      "reconnect",
      "multi-market"
    ],
    "preconditions": [
      "Broker and persistence ports are deterministic offline test doubles.",
      "The coordinator owns the order and account lifecycle for each configured market."
    ],
    "initialState": {
      "runtime": "starting, ready, reconnecting, or shutting down",
      "account": "may contain balances and open orders across markets",
      "userData": "connected or disconnected"
    },
    "inputEvents": [
      {
        "type": "STARTUP_PREFLIGHT",
        "sequence": 1
      },
      {
        "type": "USER_DATA_DISCONNECT",
        "sequence": 2
      },
      {
        "type": "RECONNECT_AND_DRAIN_EVENTS",
        "sequence": 3
      },
      {
        "type": "CLOSING_ACCOUNT_AUDIT",
        "sequence": 4
      }
    ],
    "expectedState": {
      "readiness": "trading is gated until account and event evidence is authoritative",
      "reconnect": "event draining and reconciliation complete before readiness resumes",
      "multiMarket": "shared account commitments remain consistent"
    },
    "expectedSideEffects": {
      "tradingBeforeReadiness": false,
      "externalOrderAdoption": false,
      "crossMarketOverspend": false
    },
    "invariants": [
      "Startup and reconnect readiness require authoritative account and order evidence.",
      "Cross-market reservations and commitments reconcile at the account level.",
      "The coordinator does not adopt or cancel external orders as Conservative-owned orders."
    ],
    "relatedRequirements": [
      "CON-RUNTIME-1",
      "CON-RUNTIME-2",
      "CON-RUNTIME-3",
      "CON-RUNTIME-4"
    ],
    "relatedCriticalBehaviors": [
      "STARTUP_ACCOUNT_RECONCILIATION",
      "USER_DATA_DISCONNECT_RECOVERY",
      "ACCOUNT_COMMITMENT_ALLOCATION",
      "CLOSING_ACCOUNT_OPEN_ORDER_AUDIT"
    ],
    "coverageStatus": "TEST-MAPPED",
    "coverageReason": "Startup, reconnect, account allocation, and ownership tests are linked; full end-to-end Conservative coordinator coverage remains under review."
  },
  {
    "id": "CON-SAFETY-001",
    "title": "Safety pause and shutdown preserve order ownership and prevent new risk",
    "category": "safety-risk-controls",
    "priority": "P0",
    "description": "Cover account-scoped submission blockers, exposure and safety pause gates, owned BUY cancellation, shutdown ordering, process-lock retention, and safe release.",
    "tags": [
      "safety",
      "risk",
      "shutdown",
      "ownership"
    ],
    "preconditions": [
      "The current process has explicit ownership of its canonical orders.",
      "Account and order state are reconciled before a safety transition is evaluated."
    ],
    "initialState": {
      "strategy": "running or entering a safety pause",
      "accountSafetyBlocker": "absent or active and restored from durable state",
      "ownedOrders": "may include open BUY and recovery SELL orders",
      "processLock": "held by the current process"
    },
    "inputEvents": [
      {
        "type": "ACCOUNT_SAFETY_BLOCKER_ACTIVATED_OR_RESTORED",
        "sequence": 1
      },
      {
        "type": "SAFETY_PAUSE",
        "sequence": 2
      },
      {
        "type": "SHUTDOWN_REQUEST",
        "sequence": 3
      },
      {
        "type": "ORDER_RECONCILIATION",
        "sequence": 4
      }
    ],
    "expectedState": {
      "accountAdmission": "closed for every strategy, market, side, and order purpose while the account blocker is active",
      "newBuy": "blocked while account blocker or safety pause is active",
      "ownedBuyOrders": "canceled through the current process ownership boundary",
      "processLock": "retained until shutdown recovery work is complete"
    },
    "expectedSideEffects": {
      "accountBlockerBypassedByRecoverySell": false,
      "newOrderDuringAccountBlocker": false,
      "externalOrderCancellation": false,
      "unsafeLockRelease": false,
      "newBuyDuringSafetyPause": false
    },
    "invariants": [
      "An account-scoped safety blocker closes every order path, including shutdown Recovery Seller SELL.",
      "A restored account blocker keeps startup observation-only until explicitly resolved.",
      "Safety pause cannot create a new BUY.",
      "Only current-process-owned BUY orders are canceled by the Conservative safety pause.",
      "Shutdown does not release process ownership before required reconciliation completes."
    ],
    "relatedRequirements": [
      "CON-SPEC-8.3",
      "CON-SPEC-10.1"
    ],
    "relatedCriticalBehaviors": [
      "ACCOUNT_SAFETY_BLOCKER_ADMISSION",
      "STRATEGY_SAFETY_PAUSE_BUY_CANCELLATION",
      "SHUTDOWN_PROCESS_OWNERSHIP"
    ],
    "coverageStatus": "TEST-MAPPED",
    "coverageReason": "Four-market recovery-input failure and shared-service retention tests are mapped; historical incident outcomes and other failure-ordering combinations remain under review.",
    "relatedExistingTests": [
      {
        "path": "src/bootstrap/shutdown/create-conservative-shutdown-participant.test.js",
        "name": "retains recovery-input blockers independently for all four configured markets"
      },
      {
        "path": "src/bootstrap/shutdown/create-shutdown-handler.test.js",
        "name": "retains shared services when four-market shutdown proof is blocked"
      }
    ]
  },
  {
    "id": "CON-SELL-001",
    "inputSchema": {
      "type": "object",
      "required": ["caseId"],
      "additionalProperties": false,
      "properties": {
        "caseId": {
          "type": "string",
          "pattern": "^(?:ada-real-recovery-profit|ada-historical-min-profit-dust)$"
        }
      }
    },
    "input": { "caseId": "ada-real-recovery-profit" },
    "title": "Recovery SELL quantity and price preserve profit, fees, inventory, and exchange constraints",
    "category": "sell-lifecycle",
    "priority": "P0",
    "description": "Cover recovery SELL creation, retained inventory, fee reserve, minimum profit, tick/step rounding, post-only rules, partial fills, and terminal replacement decisions.",
    "tags": [
      "sell",
      "recovery",
      "fees",
      "filters",
      "rounding"
    ],
    "preconditions": [
      "Position.spent and actual net base quantity are authoritative.",
      "A fresh same-symbol order-book snapshot is available for the post-only crossing check immediately before broker I/O.",
      "Current market metadata and trading filters belong to the same market and are fresh."
    ],
    "initialState": {
      "position": "positive quote basis and strategy-owned base inventory",
      "recoveryLedger": "confirmed net SELL proceeds accumulated from canonical fills",
      "activeRecoverySell": "absent or terminal"
    },
    "inputEvents": [
      {
        "type": "RECOVERY_SELL_PLAN",
        "sequence": 1
      },
      {
        "type": "FRESH_ORDER_BOOK_SNAPSHOT",
        "sequence": 2
      },
      {
        "type": "SELL_PARTIAL_FILL",
        "sequence": 2
      },
      {
        "type": "SELL_TERMINAL_UPDATE",
        "sequence": 3
      }
    ],
    "expectedState": {
      "retainedInventory": "keepQuantity remains reserved",
      "inventoryDisposition": "classifies KEEP_QUANTITY, SELLABLE_RESIDUAL, and EXCHANGE_CONSTRAINED_DUST using exact step and notional rules",
      "sellableQuantity": "actual net base less retained inventory and applicable fee reserve",
      "residual": "positive sellable residual is not suppressed merely because outstandingRecoveryAmount is zero; when recovery proceeds are secured, sell-through uses the current market reference"
    },
    "expectedOrders": [
      {
        "side": "SELL",
        "purpose": "RECOVERY_SELL",
        "type": "POST_ONLY_LIMIT"
      },
      {
        "quantity": "rounded down to step size",
        "price": "rounded up to tick size"
      }
    ],
    "expectedAccounting": {
      "requiredNetProceeds": "covers authoritative recovery basis plus minProfit",
      "commission": "actual fill commission is accounted separately from configured fee reserve"
    },
    "expectedSideEffects": {
      "belowMinimumQuantityOrNotional": "no exchange order is emitted",
      "staleOrMissingFilters": "no recovery SELL is submitted",
      "staleOrMissingBookSnapshot": "no post-only order is submitted"
    },
    "invariants": [
      "A recovery SELL never consumes keepQuantity.",
      "Price rounding never reduces required net proceeds.",
      "A partial SELL without a new BUY does not reprice an otherwise valid open recovery SELL.",
      "Exchange filters are checked before an order intent is emitted.",
      "Post-only crossing is checked against a fresh same-symbol book immediately before broker submission.",
      "Exchange-constrained dust is retained and is never rounded into an invalid order."
    ],
    "relatedRequirements": [
      "CON-SPEC-4.1",
      "CON-SPEC-4.2",
      "CON-SPEC-4.3",
      "CON-SPEC-4.4",
      "CON-SPEC-4.5",
      "CON-SPEC-4.6",
      "CON-SPEC-4.7",
      "CON-SPEC-4.8",
      "CON-SPEC-5.1",
      "CON-SPEC-5.3"
    ],
    "relatedCriticalBehaviors": [
      "RECOVERY_SELL_ECONOMICS",
      "RECOVERY_SELL_MARKET_METADATA_FRESHNESS"
    ],
    "coverageStatus": "TEST-MAPPED",
    "coverageReason": "The recovery SELL planner and fresh-filter tests are mapped; the complete exchange rejection and terminal-order matrix remains a separate application concern."
  },
  {
    "id": "CON-RECOVERY-002",
    "inputSchema": {
      "type": "object",
      "required": ["caseId"],
      "additionalProperties": false,
      "properties": {
        "caseId": {
          "type": "string",
          "pattern": "^(?:zro-quantity-step|positive-sub-step)$"
        }
      }
    },
    "input": { "caseId": "zro-quantity-step" },
    "title": "A profitable recovery cycle retains validated quantity-step dust as bonus inventory",
    "category": "recovery-lifecycle",
    "priority": "P0",
    "description": "Prove the incident-shaped ZRO residual and a positive fee-adjusted sub-step candidate are retained only after a profitable, fully reconciled recovery SELL.",
    "tags": [
      "recovery",
      "completion",
      "dust",
      "quantity-increment",
      "retained-inventory"
    ],
    "preconditions": [
      "The recovery SELL is terminal FILLED and its complete canonical execution history is reconciled.",
      "The full accumulated BUY cost and actual net SELL proceeds satisfy the configured minimum realized profit.",
      "A validated same-market exchange-filter evaluation proves the exact residual above keepQuantity cannot produce one executable quantity step."
    ],
    "initialState": {
      "position": {
        "activeQuantity": "0.015",
        "keepQuantity": "0.01",
        "spent": "5.405"
      },
      "recoveryLedger": {
        "netSellProceeds": "5.41779678",
        "realizedNetProfit": "0.01279678"
      },
      "exchangeFilters": {
        "quantityStepSize": "0.01",
        "evaluatedQuantity": "0",
        "evaluatedPrice": "1.089",
        "evaluatedNotional": "0.005445"
      }
    },
    "inputEvents": [
      {
        "type": "RECOVERY_SELL_FILLED_AND_RECONCILED",
        "sequence": 1
      },
      {
        "type": "CLASSIFY_EXACT_RESIDUAL_AS_QUANTITY_INCREMENT_DUST",
        "sequence": 2
      },
      {
        "type": "EVALUATE_RECOVERY_COMPLETION",
        "sequence": 3
      }
    ],
    "expectedState": {
      "completion": "eligible exactly once after the FILLED and profit gates pass",
      "retainedInventory": "0.015 total: 0.01 configured keepQuantity plus 0.005 validated dust bonus",
      "nextCycle": "the retained 0.015 is excluded from future recovery-sellable inventory"
    },
    "expectedOrders": [],
    "expectedAccounting": {
      "realizedNetProfit": "0.01279678",
      "configuredKeepQuantity": "0.01",
      "retainedDustQuantity": "0.005",
      "totalFreeQuantity": "0.015",
      "residualDisposition": "EXCHANGE_CONSTRAINED_DUST / QUANTITY_INCREMENT"
    },
    "expectedSideEffects": {
      "futileResidualSell": false,
      "dustDiscarded": false,
      "dustReusedAsFutureRecoveryInventory": false,
      "marketPausedAfterValidCompletion": false
    },
    "invariants": [
      "Only the exact active quantity above keepQuantity may be classified as dust.",
      "A positive fee-adjusted candidate below one quantity step is valid quantity-increment dust.",
      "Validated dust is retained as a bonus; it is neither sold nor discarded.",
      "Retained dust is excluded from later recovery inventory and SELL targets.",
      "Dust classification cannot bypass terminal SELL reconciliation or minimum realized profit."
    ],
    "relatedRequirements": [
      "CON-SPEC-4.2",
      "CON-SPEC-4.8",
      "CON-SPEC-6.1"
    ],
    "relatedCriticalBehaviors": [],
    "relatedSourceFiles": [
      "src/domain/strategies/conservative/recovery-completion.js"
    ],
    "relatedExistingTests": [
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-002-A: the actual ZRO 0.005 remainder is retained above 0.01 keepQuantity when a 0.01 step makes it unsellable"
      },
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-002-B: a positive fee-adjusted candidate below one quantity step is valid QUANTITY_INCREMENT dust"
      }
    ],
    "coverageStatus": "TEST-MAPPED",
    "coverageReason": "Dedicated exact-decimal domain scenarios map the production recovery-completion policy; assertion review and exact-head execution are pending."
  },
  {
    "id": "CON-RECOVERY-003",
    "inputSchema": {
      "type": "object",
      "required": ["caseId"],
      "additionalProperties": false,
      "properties": {
        "caseId": {
          "type": "string",
          "pattern": "^(?:minimum-quantity|minimum-notional)$"
        }
      }
    },
    "input": { "caseId": "minimum-quantity" },
    "title": "Minimum-quantity and minimum-notional dust require distinct matching filter evidence",
    "category": "precision-exchange-filters",
    "priority": "P0",
    "description": "Prove that MIN_QUANTITY and MIN_NOTIONAL are distinct residual classifications with their own positive, reason-specific evaluated evidence.",
    "tags": [
      "recovery",
      "dust",
      "minimum-quantity",
      "minimum-notional",
      "exchange-filters"
    ],
    "preconditions": [
      "The recovery SELL is terminal FILLED and fully reconciled.",
      "The full accumulated cost basis is recovered with at least the configured minimum realized profit.",
      "The residual amount exactly equals activeQuantity minus keepQuantity.",
      "The current market filter evidence is validated before completion evaluation."
    ],
    "initialState": {
      "activeQuantity": "1.04",
      "keepQuantity": "1",
      "residualQuantity": "0.04",
      "minimumQuantityCase": {
        "minimumQuantity": "0.05",
        "evaluatedQuantity": "0.04"
      },
      "minimumNotionalCase": {
        "minimumQuantity": "0.01",
        "minimumNotional": "5",
        "evaluatedQuantity": "0.04",
        "evaluatedNotional": "0.004"
      }
    },
    "inputEvents": [
      {
        "type": "EVALUATE_MIN_QUANTITY_RESIDUAL",
        "sequence": 1
      },
      {
        "type": "EVALUATE_MIN_NOTIONAL_RESIDUAL",
        "sequence": 2
      }
    ],
    "expectedState": {
      "minQuantity": "eligible only when evaluatedQuantity is below the positive minimumQuantity",
      "minNotional": "eligible only when quantity meets minimumQuantity and positive evaluatedNotional is below positive minimumNotional",
      "retainedInventory": "1.04 in either valid case"
    },
    "expectedOrders": [],
    "expectedAccounting": {
      "residualQuantity": "0.04",
      "configuredKeepQuantity": "1",
      "totalFreeQuantity": "1.04"
    },
    "expectedSideEffects": {
      "filterReasonsInterchanged": false,
      "residualDiscarded": false,
      "invalidFilterEvidenceAccepted": false
    },
    "invariants": [
      "MIN_QUANTITY evidence must prove the evaluated candidate is below the positive minimum quantity.",
      "MIN_NOTIONAL evidence must prove the evaluated quantity meets its minimum and evaluated notional is positive but below its minimum.",
      "The exact physical residual is retained above keepQuantity only after matching reason-specific evidence.",
      "A residual cannot be relabeled with a different filter reason to make completion eligible."
    ],
    "relatedRequirements": [
      "CON-SPEC-4.2",
      "CON-SPEC-4.8",
      "CON-SPEC-6.1"
    ],
    "relatedCriticalBehaviors": [],
    "relatedSourceFiles": [
      "src/domain/strategies/conservative/recovery-completion.js"
    ],
    "relatedExistingTests": [
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-003-A: a residual below minimum quantity is retained only with matching MIN_QUANTITY evidence"
      },
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-003-B: a quantity-valid residual below minimum notional is retained only with positive evaluated notional"
      }
    ],
    "coverageStatus": "TEST-MAPPED",
    "coverageReason": "Dedicated domain cases map both reason-specific evidence contracts; assertion review and exact-head execution are pending."
  },
  {
    "id": "CON-RECOVERY-004",
    "inputSchema": {
      "type": "object",
      "required": ["caseId"],
      "additionalProperties": false,
      "properties": {
        "caseId": {
          "type": "string",
          "pattern": "^(?:sellable-residual|zero-notional|non-terminal-sell|below-minimum-profit|price-filter-blocked)$"
        }
      }
    },
    "input": { "caseId": "sellable-residual" },
    "title": "Residual dust never bypasses recovery completion gates or hides sellable inventory",
    "category": "recovery-lifecycle",
    "priority": "P0",
    "description": "Prove that sellable residuals, malformed dust evidence, non-terminal SELLs, insufficient profit and price-filter blocks cannot be accepted as completed dust.",
    "tags": [
      "recovery",
      "completion-gates",
      "dust",
      "fail-closed",
      "sell-through"
    ],
    "preconditions": [
      "The domain evaluator receives the exact active quantity, keepQuantity, full cost basis and confirmed net proceeds.",
      "Any supplied inventory disposition is explicit evidence from the validated same-market filter evaluation."
    ],
    "initialState": {
      "activeQuantity": "1.04",
      "keepQuantity": "1",
      "realizedNetProfit": "0.01",
      "residualQuantity": "0.04"
    },
    "inputEvents": [
      {
        "type": "EVALUATE_WITHOUT_DUST_EVIDENCE",
        "sequence": 1
      },
      {
        "type": "EVALUATE_WITH_INVALID_MIN_NOTIONAL_EVIDENCE",
        "sequence": 2
      },
      {
        "type": "EVALUATE_WITH_NON_TERMINAL_SELL",
        "sequence": 3
      },
      {
        "type": "EVALUATE_BELOW_MINIMUM_PROFIT",
        "sequence": 4
      },
      {
        "type": "EVALUATE_WITH_PRICE_FILTER_BLOCK",
        "sequence": 5
      }
    ],
    "expectedState": {
      "sellableResidual": "cycle remains unresolved and requires sell-through",
      "invalidDustEvidence": "completion rejected with INVALID_EXCHANGE_CONSTRAINED_DUST_EVIDENCE and pause",
      "nonTerminalSell": "completion rejected with RECOVERY_SELL_NOT_FULLY_FILLED",
      "insufficientProfit": "completion rejected with RECOVERY_SELL_FAILED_MIN_PROFIT and pause",
      "priceFilterBlock": "not normalized as dust and cannot authorize completion"
    },
    "expectedOrders": [],
    "expectedAccounting": {
      "freeQuantityOnRejectedCompletion": "0",
      "retainedInventoryTransfer": "none"
    },
    "expectedSideEffects": {
      "prematureCycleCompletion": false,
      "invalidDustTransfer": false,
      "priceFilterFailureReclassifiedAsDust": false
    },
    "invariants": [
      "An ordinary sellable residual above keepQuantity must continue sell-through.",
      "Zero evaluated notional is not valid MIN_NOTIONAL evidence.",
      "Dust cannot bypass a terminal FILLED recovery SELL requirement.",
      "Dust cannot bypass the configured minimum realized-profit requirement.",
      "A price-filter block is not one of the supported dust reasons.",
      "Rejected completion never transfers keepQuantity or residual inventory into free retained quantity."
    ],
    "relatedRequirements": [
      "CON-SPEC-4.8",
      "CON-SPEC-6.1"
    ],
    "relatedCriticalBehaviors": [],
    "relatedSourceFiles": [
      "src/domain/strategies/conservative/recovery-completion.js"
    ],
    "relatedExistingTests": [
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-004-A: sellable residual above keepQuantity is not classified as dust"
      },
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-004-B: zero evaluated notional fails closed instead of authorizing MIN_NOTIONAL dust"
      },
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-004-C: dust cannot bypass the terminal FILLED recovery SELL requirement"
      },
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-004-D: dust cannot bypass the configured minimum realized-profit requirement"
      },
      {
        "path": "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
        "name": "CON-RECOVERY-004-E: a price-filter block is never reclassified as exchange-constrained dust"
      }
    ],
    "coverageStatus": "TEST-MAPPED",
    "coverageReason": "Named negative-path scenarios cover the principal completion gates and non-dust outcomes; assertion review and exact-head execution are pending."
  }
]

# The orchestrator runs on the session's model; the orchestratorModel option is removed

Status: accepted.

## Decision

The plugin no longer accepts an `orchestratorModel` option and no longer sets the orchestrator agent's model. The orchestrator always runs on the model the session has selected in OpenCode's model picker. The three worker tiers are unaffected: each is launched as a subagent in a fresh child session and takes its model from its bound model in `models`.

## Why

Setting the orchestrator's model on the agent had no effect once the user had picked a model, because OpenCode resolves a session's request model from the session's own selection, which takes priority over any model set on an agent. A live test confirmed this (switching the session's model picker switched the orchestrator's model; no host version recorded, unverified). It is consistent with the `@opencode/plugin` session type docs, which say a request's model "starts as the Session's or agent's selection". Keeping the option would document a control the host does not honour, against guideline 5 of [ADR 0013](0013-development-guidelines.md).

## Alternatives rejected

- Keeping `orchestratorModel` and only documenting the override: it documents an option that does nothing in the common case, which misleads users.
- Forcing the model through the experimental `model.resolve` session hook: it is marked Experimental, and it can only swap to a model from the same provider, so it cannot deliver the original use case of running the orchestrator on a different provider than the tiers.
- Removing the option and letting the session picker be the control: chosen, because it follows guideline 5 of ADR 0013 and the picker is already how a user switches the orchestrator's model.

## Consequences

- Removing the option is a breaking change: a configuration that still contains `orchestratorModel` is now an unknown-option error and the plugin enters setup-needed mode until the user deletes the line.
- Users who wanted a cheaper orchestrator change the session's model in the picker instead.
- The README options table loses the `orchestratorModel` row and gains a paragraph explaining the corner case, and the CHANGELOG records the breaking removal.

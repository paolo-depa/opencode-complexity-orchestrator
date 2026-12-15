# Three fixed complexities; the user binds only the models

Status: accepted.

## Decision

The plugin defines exactly `low`, `medium` and `high`, with fixed definitions, prompts and escalation rules. The user chooses which model serves each tier. The separate orchestrator model this ADR allowed was later removed (see [ADR 0014](0014-orchestrator-runs-on-the-session-model.md)).

## Why

The orchestrator's routing table, the triage rules and the escalation protocol all depend on a known ordering and meaning of the tiers. Dynamic tiers would make those rules unverifiable.

## Alternatives rejected

- User-defined tiers (their own names, descriptions and models): the routing table, the triage rules and the escalation protocol all depend on a fixed ordering and meaning, so the rules would become unverifiable.

## Consequences

- User-defined tiers can be added later without breaking the fixed three.

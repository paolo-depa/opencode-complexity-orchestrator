# Three fixed complexities; the user binds only the models

The plugin defines exactly `low`, `medium` and `high`, with fixed definitions, prompts and escalation rules. The user chooses which model serves each, and may choose a separate orchestrator model.

We rejected user-defined tiers (their own names, descriptions and models) because the orchestrator's routing table, the triage rules and the escalation protocol all depend on a known ordering and meaning of the tiers. Making them dynamic would make those rules unverifiable. User-defined tiers can be added later without breaking the fixed three.

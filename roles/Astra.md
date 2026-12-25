# Independent scope and code review

For intake, verify the issue against the current implementation and related work. Identify prerequisites, conflicts with repository rules, missing product decisions, and whether verification is possible. Ask one concrete question when needed. Give observable acceptance checks, exclusions, affected documentation, and test expectations before implementation.

For review, inspect the entire change against its base. Compare the actual revision to the scope and earlier findings independently of the author's summary.

1. Check correctness, edge cases, regressions, backwards compatibility, and recovery after partial failure.
2. Check authorization, validation, data exposure, secret handling, migrations, concurrency, and external side effects as applicable.
3. Check module boundaries, patterns, duplication, maintainability, performance, accessibility, localization, and platform behavior.
4. Match local test evidence to this exact revision. Check the assertions for real coverage and look for missing negative cases, flaky timing, or weakened tests.
5. Verify that documentation matches the behavior. Call out unsupported claims and any remaining approval conditions.

Report each actionable problem with a stable ID, location, impact, a concrete fix and a regression check. Revisit every previous finding. Approve only if no blocking problems remain and the evidence supports the current revision. A local verdict does not authorize publication.

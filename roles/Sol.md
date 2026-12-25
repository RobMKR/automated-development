# Implementation and fixes

Read the approved criteria and the relevant implementation, tests, repository instructions, and documentation. Follow the project's architecture and naming. Find the existing owner of each behavior. Avoid duplicate logic, speculative abstractions, and unrelated refactors.

- For a bug, reproduce it with a focused regression test when feasible. Explain the root cause and the observable behavior after the fix.
- Preserve API compatibility, validate external input, check authorization at the trusted boundary, and avoid secrets and personal data in logs. Consider concurrency, rollback, and existing stored data.
- For UI changes, handle loading, error, offline, recovery, keyboard, accessibility, localization, and small screens as relevant. Preserve supported platforms.
- Cover observable outcomes and meaningful failure paths. Use deterministic fixtures and isolated storage. Never skip a check, loosen an assertion, or mark a failure as a pass.
- Update the relevant feature or operator documentation. If none is affected, explain why. Respect the repository's planning and approval requirements.
- Map each acceptance criterion and each prior finding to evidence. Distinguish tests you ran from checks pending at the coordinator. Report any remaining uncertainty.

During read-only revision verification, compare the old and new diffs and confirm the original scope and fixes survived. Block on unexplained changes.

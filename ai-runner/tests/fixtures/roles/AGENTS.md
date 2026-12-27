# Role admission and evidence

Keep scripted SDK output, assigned identities and trusted observations distinct. For a correction, retain the original finding, fresh check and independent recheck. A role response alone cannot authorize a commit. Preserve provenance in [captured checker evidence](f6-observations.json).

Run the [role integration cases](../../integration/roles/). Seed only the checkpoint needed by the case, verify the seed succeeded and drive later operations through real ports. Close both ledger connections and retire only this case's projections and private homes.

Wrap admission tests in `aroundEach(withRoleWorkspace)` using the [role workspace](workspace.ts). Each test owns a parent directory for all its assignments. Register disposable database connections before seeding. A module-level list of roots lets one test delete a sibling’s live prompt.

# Fresh distribution

Exercise the public launcher from outside a source-only checkout. Retain the path with spaces, symlink, missing-build and missing-Node checks. Start without generated output. Then leave an obsolete module in `dist/` and repeat the documented build. Check the stale file is gone, adjacent files survive and the operator helper still works.

For an offline [component run](../AGENTS.md), set both `NPM_CONFIG_OFFLINE=true` and `NPM_CONFIG_CACHE` to an absolute, populated npm cache path. Verify the lockfile stays unchanged and fresh processes read the initialized recipe and the separate launcher and target revisions. Keep npm configuration and HOME disposable. Remove only the test root, leaving the supplied cache intact.

# Maintain the installer

Keep root lifecycle scripts thin. Put argument handling, messages and orchestration in [interfaces.sh](interfaces.sh), decisions on supplied facts in [domain.sh](domain.sh), and discovery, checksums, staging, mutations and rollback in [infrastructure.sh](infrastructure.sh). Keep filesystem access out of domain decisions.

Keep install, update and removal compatible with built-in macOS Bash and utilities. Preserve user files, preview by default and require `--apply` for mutations. Check runtime package changes against the [installation guide](../documentation/installation.md#shared-destinations).

- Good changes test an ownership decision with supplied facts and exercise the real command against a disposable home.
- Bad changes infer ownership from a destination name alone or introduce a package manager dependency.
- After changing installation behavior, run `bash tests/test_install.sh` from the checkout root. Check affected selectors and lifecycle commands, including preview and conflict or rollback behavior, using disposable homes.

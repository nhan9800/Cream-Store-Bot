# Bot hosting disk cleanup

## Hosting checks and alerts

Store 1 samples the shared VibeHost application directory with a 30-second bounded
`du -skx .` after startup and once per hour. The estimate uses allocated blocks and
the 3 GiB plan. Set `VIBEHOST_QUOTA_MIB` if the provider changes the quota. The
provider panel remains authoritative. Public health returns a cached bucket only
and never initiates disk I/O. Warning starts at 80% and critical at 90%. A failed
or expired sample raises a monitoring failure without taking checkout offline.

The read-only `production-health.yml` workflow checks the website revision, both
dependencies, catalog and Discord connections. GitHub schedules it at minutes
09, 24, 39 and 54 of each hour. It also runs on manual dispatch from main and
on pushes to main that change the monitor or its workflow. Check the event
type in Actions to verify scheduled delivery. A manual or push run cannot
confirm that the schedule fired. Only failed probes repeat after 20 and 40 seconds. A sustained
failure produces a GitHub Actions error. Notification delivery follows the
repository user's Actions preferences. No Discord notifications or customer writes.
An initial website HTTP 403 is an explicit warning with unknown status. A partial
denial requires another successful web check and both bots. Total loss of web
visibility, a blocked bot, or an unresolved 503 still fails the run.
The monitor asks readiness to check catalog data with `x-cenar-check: catalog`.
This gives an independent signal when the public HTML check is denied. Older
web releases explicitly report that this extra check is unavailable. A 403
stops retries for that endpoint. Match a logged Ray ID and UTC timestamp
against Cloudflare security events and origin logs before changing any rule.

The monitoring log splits time to response headers from body processing and
reports web process uptime in seconds when present. A successful request
taking at least five seconds or succeeding on retry raises a warning. These
timings include the network path. Compare uptime across samples before
attributing a delay to an application restart.

After the full release tests, promotion compares the verified commit with
`origin/bot-production`. If only the monitor, its test, this guide or the two
associated Actions workflows differ, VibeHost keeps the deployed revision.
Any pending runtime difference still requires a normal promotion.

Supervised installs now use a fresh, randomly named npm download cache inside
their private staging directory. The installer drops that cache on normal exit
or failure. Existing shared caches, current modules, unknown directories, rollback
copies and customer data are outside this operation. A killed process may leave
an incomplete stage requiring separate inspection.

The VibeHost supervisor previously retained every dependency stage after `npm ci`. Each completed stage can contain a whole `previous-node_modules` installation. These are rollback snapshots, so retaining all of them can fill the3GiB hosting quota.

`scripts/cleanup-dependency-stages.mjs` measures allocated bytes without following symlinks and audits before deleting. The exclusively locked supervisor invokes it only after a validated source revision and native runtime are ready, before starting the stores. Cleanup failure does not prevent bot startup.

## Retention and boundaries

- Only direct `.vibehost/dependencies-XXXXXXXX` directories with the supervisor's recognized package manifests and known stage contents are eligible.
- Recognize the installer's optional `scripts` directory only when it contains the single regular, unlinked `patch-dependency-compat.js` file of at most64KiB. Unknown scripts, linked directories/files and larger files remain protected. This prevents the parser security update from creating permanently skipped dependency snapshots.
- Keep the two newest stages, plus the newest stage containing rollback modules if newer failed installs occupy those two slots.
- Preserve any stage younger than24hours, the current install stage and stages referenced by live `node_modules` symlinks. Skip unfamiliar content, external/symbolic stage roots and filesystem mount boundaries.
- Verify current native dependencies before applying. Recheck revision/path/inode/manifest identity, rename each candidate within the same state directory and recheck the deletion target before removing it. Symlink destinations are never traversed.
- SQLite, data, backups, environment files, current node_modules, Git history, assets, source and npm's cache are outside deletion scope.
- Scan has its own60second budget, native preflight45seconds, deletion a fresh180second budget and the supervisor a300second total timeout. Each completed removal emits progress even if later cleanup stops. Default CLI is audit only. Applying manually must hold the same exclusive supervisor lock while no managed installer is running.

Console emits aggregate `[hosting-cleanup] plan`, `removed` and `result` records with stage names, allocated bytes, retained/deleted counts and reclaimed bytes. No environment contents or customer records are printed. Hosting quota percentage must be checked in the actual panel after it refreshes; allocated file bytes are not an assertion about the provider's quota accounting.

On each managed restart and at most once per hour while the bots run, old stages are bounded again. The hourly check holds the same exclusive supervisor lock and does not stop the bots, allowing recent stages to age out after24hours without requiring another deployment. Recovery retention and runtime guards remain unchanged. Actual cleanup/deployment evidence is kept in the project's `.project-memory/ACTIVE.md`.

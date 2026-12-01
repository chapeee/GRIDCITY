# Backup & Restore audit (2026-11-29)

Branch `qa/backup-restore-audit`, from `main` at `11cae80`. Nothing in the app code was changed: this
is the list of issues to work through. Every result below comes from a real run, with the data
checked afterwards (checksums, fingerprints of every file, row hashes), not from exit codes.

## Test environment (isolated)

No production server, real hosts file, real vault or real data was used. The app ran on its own
config, data and SSH folders on port 4710.

| Part                 | What                                                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source server `src`  | Debian 12 over SSH (root and a non-root `ops` user): `/srv/app` 1.1 GB, 2,087 entries (1 GiB file, unicode / tab / newline / quote / dash names, symlinks, hardlinks, fifo, 600/700/1777/2775 modes, `www-data` and `appgrp` owners, an ACL, an xattr), `/etc/myapp`, SQLite with 100k rows |
| Fresh server `fresh` | Same image, empty: the "complete server recovery" target                                                                                                                                                                                                                                    |
| SFTP storage `store` | Same image, non-root `ops` user                                                                                                                                                                                                                                                             |
| Tiny server `tiny`   | 50 MB backup disk, 200 MB `/srv`: disk-full cases                                                                                                                                                                                                                                           |
| Databases            | PostgreSQL 17 (1.1M rows, enum, jsonb, bytea, view, materialized view, trigger, grants, extension), MySQL 8.4 (200k rows, trigger, procedure, view), MongoDB 8, Redis 7.4 (all types, binary, TTL, db 3), SQL Server 2022, Firebird 5                                                       |
| Destinations         | Local disk, AWS S3 (LocalStack), MinIO, SFTP                                                                                                                                                                                                                                                |
| Docker host          | The e2e target (Trivy installed). Actions only on the `gcqa-*` test containers                                                                                                                                                                                                              |

The repo's own backup integration test hard-codes ports 15432 and 16379, and on this machine those
belong to another project's PostgreSQL and Redis (`warmbly`). It was run on a copy pointed at
isolated ports instead (see issue 17).

## What works (verified)

- **Unit tests**: 76 pass. **Integration suite** (real services): 10/10 pass, SQL Server and Firebird included.
- **Full files backup, 1.1 GB, encrypted, to 4 destinations**: 125 s, every copy SHA-256 verified.
- **Complete server recovery to a fresh server**: every one of the 2,083 regular files byte-identical. Owners,
  modes (600, 700, 1777, setgid 2775), mtimes, symlinks (relative, absolute, dangling), hardlinks
  and every odd file name are kept. Unknown groups keep their numeric id.
- **Incremental chain** (full + 2 incrementals): content of every file correct, including a
  1 GiB file changed between backups.
- **PostgreSQL**: 1.1M rows, sequences, trigger, extension, comment and materialized view identical, in both
  docker-image and docker-exec modes.
- **MySQL**: table checksums, trigger, procedure, view and AUTO_INCREMENT identical, both into a new
  database and in place.
- **MongoDB (mongodump)**: dbHash, unique and TTL indexes and the view identical.
- **Redis**: all types, binary values, TTL and a second database identical after FLUSHALL + restore.
- **SQLite**: over SSH, restored on another server, identical (`integrity_check` ok). In place, the old file is kept.
- **SQL Server**: full + 2 differentials; restoring the first differential gives exactly its data. No `.bak` left behind.
- **Docker volume**: modes, owners, symlink and content identical.
- **Docker container**: the image runs and the change is kept; the secret env var is not in the manifest.
- **Custom command**: works; a failing command fails the backup.
- **Corruption**: a flipped byte or a truncated copy is detected by verify and on restore.
  - Restore falls back to another intact copy file by file.
  - With every copy damaged, the restore fails before anything on the target is touched.
- **Kill mid-backup**: after the restart the run is "interrupted", the staging file is removed, the SFTP `.partial` is removed and no S3 multipart uploads are left.
- **Network failures**: killing `tar`, killing the SSH session or freezing the server (detected after 19 s) fail the backup cleanly, with no hang.
- **Destination down mid-upload**: the run is "partial", the other copies are verified, and both warning notifications are sent.
- **Passphrase change**: older backups and chains that mix both passphrases still restore.
- **Lifecycle**:
  - `fullEvery` is respected.
  - Deleting a backup that others build on is refused.
  - Retention `keepLast=1` keeps the whole chain the newest backup needs.
  - A deleted job's backups still restore.
- **Schedules**: per-minute cron runs on time; an invalid cron is refused; a missed run runs exactly once at the next start (but see issue 4).
- **Security**:
  - Missing or bad token → 401; foreign Origin → 403; the event stream needs the token.
  - No passphrase or DB password appears in `state.db`, the logs, the backup files or any API response.
  - Encrypted files contain no plaintext.
  - Passwords reach tools through the environment, not the command line.
  - A job name like `../../../../tmp/evil` becomes a safe key.
- **UI (Chrome)**: the dashboard, jobs and restore tabs are correct; a full restore driven from the UI (other server, typed confirmation) works.
- **MCP**:
  - Missing token → 401; initialize works; all 13 tools answer.
  - Approval cards: `run_command` allowed → runs; `rm -rf` flagged "asks even with allow all" and, when denied, nothing runs.
  - `container_action restart` is allowed and reported "DONE and VERIFIED".
- **New features**:
  - Image scanning is off by default; scanning while off is refused (409); switching it on or off is audited.
  - What changed records containers added and removed, and actions taken through GRIDCITY (who allowed them).

## Issues

Severity: **High**: data loss, wrong restore or a backup that silently does not protect. **Medium**:
fails where it should work, misleading status, leaks storage. **Low**: messages, docs, polish.

### High

1. ✅ **Fixed** · **Chain restore with "Apply deletions" fails when a folder was deleted between backups (server target).**
   Deletions run `xargs -0 rm -f`, which cannot remove directories.
   - Result: `removing deleted files failed (exit 123): rm: cannot remove 'deep/a/b/c/d': Is a directory`.
   - The restore stops after the second backup of three, so the target is left half-restored and marked failed.
   - On a local target the same case leaves the empty folders behind.
   - Fix: delete files first, then folders deepest-first (`rmdir`, or `rm -rf` limited to recorded paths).
   - Where: `sources/files.ts` restore.
2. ✅ **Fixed** · **Incrementals miss permission and owner changes.**
   - The change test only compares size and mtime.
   - Seen: `chmod 600 public/f4.txt` after the full backup was restored as **644 (world-readable)**, and `chown ops public/f5.txt` was restored as `www-data`.
   - Security relevant: a key made private after the full backup becomes readable again after recovery.
   - Fix: include ctime (`%C@`), or mode, uid and gid, in the index.
   - Where: `parseFindOutput`, `walkLocal`, `diffIndex`.
3. ✅ **Fixed** · **PostgreSQL restore drops every GRANT** (`--no-acl`).
   - `shop_app` had 3 table grants before, and 0 after a restore into a new database or in place.
   - After a real recovery, the application's DB user gets "permission denied".
   - Fix: keep ACLs by default when restoring into the same server, and make "skip owners/grants" an option.
4. ✅ **Fixed** · **The catch-up of a missed scheduled run always fails for server-based jobs.**
   - It fires at startup, before SSH connections are up, so it fails with `src is not connected over SSH right now` and sends a failure alert.
   - The same happens to any scheduled run during a short disconnect: there is no retry.
   - Fix: wait for the connection (with a timeout) before starting a run on a server, and retry a scheduled run a few times.
5. 🟡 **Partly fixed** (the manual script works; import is still open) · **No way to restore without this GRIDCITY's history.**
   - Restores only work from runs recorded in `state.db`. If the GRIDCITY machine itself is lost, a new install cannot see or restore the backups on S3/SFTP, even with the passphrase.
   - The only documented way is the manual script, which is broken (issue 9).
   - Fix: "Import backups from a destination" (read the `.manifest.json` files, rebuild the chains).

### Fixes so far (re-tested on the isolated servers)

| #   | Change                                                                                                                                               | Re-test                                                                                                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | Deleted paths are removed deepest first; folders with `rmdir` (only when empty, otherwise kept with a warning).                                      | The chain that failed with `rm: cannot remove ... Is a directory` restores; `deep/a/b/c` and the deleted files are gone. |
| 2   | The file index also stores `mode:uid:gid`; a change there counts as changed. Older indexes (no such field) are compared as before.                   | chmod 600 / chown / chmod 700 on a folder: the incremental stores 4 entries; restored modes and owners equal the source. |
| 3   | `pg_restore` keeps owners and GRANTs by default. New restore option `skipPrivileges` (API) leaves them out; a "role does not exist" failure says so. | `shop_app` has its 3 grants after restore and reads the 1,000,000 orders; with `skipPrivileges` it has 0.                |
| 4   | A scheduled run waits up to 3 minutes for the SSH connections it needs (source server, SFTP destinations), then runs.                                | Missed run at restart: "waits for SSH to src, store", then success 2 s later (before: always failed).                    |
| 9   | `docs/BACKUPS.md` script: 36-byte header, streams, checks the magic. `streams.ts` comment corrected.                                                 | Decrypts the 1.1 GB backup; a wrong passphrase exits 1.                                                                  |

Still open for issue 5: import backups from a destination (read the manifests, rebuild the chains).

### Second round (2026-12-01)

Re-tested on the same isolated containers (port 4710) after a rebuild. Unit tests: 755 pass.

| #   | Change                                                                                                       | Re-test                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 3   | The restore dialog has a "Skip owners and grants" checkbox (PostgreSQL only, off by default).                | Shown for a PostgreSQL backup in Chrome; no console errors.                                             |
| 8   | Verify checks every copy, a missing file counts as a failure, one overall result ("1 of 3 copies failed …"). | SFTP copy damaged: Local and MinIO `verified`, SFTP `failed`; the alert names the damaged copy only.    |
| 10  | Excludes are passed to `find` (`-prune`); a "Permission denied" names the folder and suggests a fix.         | Non-root: "src-ops cannot read private … Exclude it, or connect as…"; excluding `private` gets past it. |
| 12  | Local and SFTP backup files are created 600, folders 700.                                                    | On the SFTP server: file and manifest `600`, folder `700` (before: 644 / 666).                          |
| 13  | A cancelled or failed SFTP upload removes its `.partial`.                                                    | Cancel during upload of the 1.1 GB job: no new `.partial` (the 29 Nov orphan was removed by hand).      |
| 15  | SQLite in-place restore keeps the old file's owner and mode (the folder's owner when there is no old file).  | `ops:ops 660` before and after the restore (before: `root:root`).                                       |
| 16  | "Test source" checks that the folder, file or database exists (MySQL: the schema).                           | `/nope`, a missing SQLite file, PostgreSQL `nope`, MySQL `nope`: refused; existing ones Ready.          |
| 17  | Integration test ports come from `BACKUP_TEST_*_PORT` (defaults kept).                                       | Type-checked; not run against services in this round.                                                   |
| 19  | A process with no exit code says it was stopped or its connection was lost.                                  | Unit test.                                                                                              |
| 20  | An SFTP "Failure" while writing says the disk is most likely full.                                           | Not re-run (needs the tiny disk case).                                                                  |
| 26  | An S3 prefix with `..` is refused.                                                                           | Unit test.                                                                                              |
| 28  | MCP tools that answer `{ error }` set `isError: true`.                                                       | Unit tests (MCP suite) pass.                                                                            |
| 29  | `list_containers` says scanning is switched off when it is.                                                  | Type-checked.                                                                                           |

Also fixed: the job editor checked a stale source status when saving right after an edit.

### Third round (2026-12-01, as a user)

Went through Discover, a new job, a backup, a restore to another server, History, Storage and
Notifications in Chrome, then re-tested on the servers. Checked first and not bugs: the dashboard
skips cancelled runs when it says a job is failing; Restore and Verify are disabled for a cancelled run;
the AWS S3 failures in this round come from the LocalStack container being stopped.

| #        | Change                                                                                                                                                                                         | Re-test                                                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 11       | A files or SQLite restore that cannot fit is refused before anything is downloaded or written (free space plus what the target folder holds).                                                  | 1.08 GB into the 200 MB `tiny` disk: refused in 0.5 s, disk untouched. The same backup into `fresh` and a 55 KB one into `tiny`: success.  |
| 14       | After a restart, a copy that finished but was still being verified is removed with its manifest. A copy that fails or is cancelled after its upload finished is removed too.                   | Killed GRIDCITY while the local 1.08 GB copy was being verified: after the restart the file and manifest are gone, the run is interrupted. |
| 23       | A failed or cancelled restore says whether the target was touched ("Nothing was changed" / "may be partly restored: run the restore again").                                                   | Refused restore: "Nothing was changed". Cancel after 100 MB of a 1 GB restore: "… may be partly restored".                                 |
| 31       | The dashboard says "Nothing running now. Just finished:" above finished cards.                                                                                                                 | Chrome.                                                                                                                                    |
| 32 (new) | Cancelling a backup sent one "Storage error" alert per destination (email and chat too), each worded differently. Now no alert; every copy says "cancelled by the user".                       | Cancel during upload of the 1.1 GB job: 0 notifications (before: 4).                                                                       |
| 33 (new) | Discover did not show "covered" for a connected database whose job runs in its container (SQL Server always does), nor for a database container whose connection is backed up by a driver job. | `mssql`, `gcqa-redis`, the MySQL container: covered.                                                                                       |
| 34 (new) | New job names included no server: `/etc` on five servers gave five jobs named "Files and folders · /etc". Now "… · fresh:/etc".                                                                | Chrome.                                                                                                                                    |
| 35 (new) | "Also delete files that were removed" was offered for a single full backup, where it does nothing. Shown only for chains.                                                                      | Chrome: hidden for a full, shown for full + 2 incrementals.                                                                                |

Still open: 5 (import from a destination), 6 (PostgreSQL in-place "failed" status: `--single-transaction`
would turn common harmless errors, such as "must be owner of extension plpgsql", into hard failures, so it
needs a careful design), 7, 18, 21, 22, 24, 25, 27, 30, and the raw cron text of 31.

### Medium

6. **Restoring over an existing PostgreSQL database is reported "failed" when it actually restored.**
   - If the schema holds an object that isn't in the backup, `pg_restore --clean` can't drop the schema and exits 1 ("errors ignored on restore: 2").
   - All data was in fact restored, so the "failed" status is false, and the extra table also remains.
   - Without `--single-transaction` / `--exit-on-error`, a real error mid-restore would leave a half-restored database.
   - Fix: run with `--exit-on-error --single-transaction`, report "errors ignored" as warnings, and offer "drop the database first".
7. **MongoDB driver mode changes types**: `NumberLong` values that fit in a double come back as int32/double (dbHash differs; schema validation on `long` would break). Large values keep precision. Fix: read with `promoteLongs: false` / `useBigInt64`, or write Long back. mongodump mode is exact.
8. ✅ **Fixed** · **Verify all stops at the first damaged copy.**
   - The other destinations aren't checked in that pass.
   - The alert says "no intact copy could be downloaded" although 2 intact copies exist.
   - Also: when a file is missing, the verify still ends as "success".
   - Fix: check every copy, then report per copy and give one overall result.
9. ✅ **Fixed** · **The documented decrypt script doesn't work** (`docs/BACKUPS.md`).
   - It starts the ciphertext at byte 37, but the header is 36 bytes. Result: `unable to authenticate data` on a valid file.
   - With 36 it decrypts the 1 GB backup correctly.
   - The script also reads the whole file into memory, so it can't handle very large backups.
   - The comment in `streams.ts` also says "37-byte header".
   - Fix: correct the offset, stream the input, and add a test that runs the documented script.
10. ✅ **Fixed** · **One unreadable folder fails the whole files backup, and excluding it doesn't help.**
    - As a non-root user, `find` exits 1 on `./private` (mode 700, owned by root), so the backup fails.
    - Exclude patterns are only applied after `find` has listed everything, so excluding `private` changes nothing.
    - Fix: pass excludes to `find` (`-prune`), and offer "skip unreadable files with a warning". The error should suggest another user or sudo.
11. ✅ **Fixed** · **Restore doesn't check free space.**
    - A 1.08 GB restore into a 200 MB disk fills it to 100% and leaves a truncated, half-extracted tree on top of the existing data.
    - Fix: compare `rawBytes` with the target's free space first and refuse (or warn).
12. ✅ **Fixed** · **SFTP backups are world-readable on the storage server.**
    - Backup files are written 644 and manifests **666** (world-writable).
    - Other users on that server can read unencrypted dumps or tamper with manifests.
    - Fix: create files 600 (and folders 700).
13. ✅ **Fixed** · **Cancelling a backup leaves the SFTP `.partial` (36 MB here) forever.** S3 cleans up; SFTP does not, and
    the restart recovery only looks at runs still "running". Fix: clean up partials on cancel too.
14. ✅ **Fixed** · **A copy finished just before a crash becomes an orphan.**
    - The local copy finished just before the kill, so a complete 1 GB file and its manifest stay on disk.
    - History marks that copy "failed", so neither retention nor deletion ever removes it.
    - Fix: on recovery, remove the recorded key as well as `.partial` for unfinished targets.
15. ✅ **Fixed** · **SQLite in-place restore changes the owner of the database file** (`ops:ops` → `root:root` when the
    SSH user is root), so the app running as `ops` can no longer write to its database. Fix: keep the old
    file's owner and mode.
16. ✅ **Fixed** · **"Test source" says Ready for things that don't exist**: a missing folder `/nope` and a missing database `nope`
    both pass, because the test only checks that the tool is installed. Fix: check the path or database too.
17. ✅ **Fixed** · **The integration test hard-codes ports used by other local services** (15432, 16379). On a machine
    with other projects it can connect to their databases. Fix: read ports from env (defaults kept) or
    use random ports.
18. **MCP has no backup tools.** An agent can't list backups, read backup health, start a backup or prepare
    a restore (with the same approval card). Suggested: `list_backups`, `backup_status`, `run_backup`
    (approval) and `restore_plan` (read-only).

### Low

19. ✅ Fixed · Killed processes show `tar failed (exit null):` with no text. They should say "the connection was lost" or "was stopped".
20. ✅ Fixed · A full SFTP destination shows "Failure" (the raw SFTP code). It should say "no space left on the destination".
21. FIFOs (and sockets) are skipped silently. Log how many were left out.
22. ACLs and extended attributes are not kept (`tar` without `--acls --xattrs`). Offer it for full server recovery.
23. ✅ Fixed (the message) · A cancelled restore leaves partial files (for example a truncated 115 MB `large.bin`) with no warning in the UI.
24. File incrementals store a whole changed file again (5 MB appended to 1 GiB → 1 GiB stored). This is by design; say so in the docs.
25. Mongo driver and Redis backups are not point-in-time (documents and keys can change while the backup is being read). Say so in the docs.
26. ✅ Fixed · The S3 destination prefix accepts `../../etc` (the test passes). Refuse `..` segments.
27. A missed-schedule catch-up and failed runs send the alert immediately; there is no grace period. See issue 4.
28. ✅ Fixed · MCP tool errors return `isError: false` with `{"error": …}`. `diagnose` with an unknown target names `""` instead of the target.
29. ✅ Fixed · `list_containers` says "not scanned (needs Trivy on the server)" when Trivy is installed but scanning is switched off.
30. Image scans run 2 per server every 15 min. With ~65 images on a host, a new container can wait hours for its first scan, and there is no "scan this image now".
31. `scheduleText` for `* * * * *` is the raw cron, not words. The dashboard shows "Nothing running" above a just-finished operation card.

## Not verified

- **"What changed" for ports and packages**: the test server image has no `ss`/`netstat`, so ports could not be read there. Containers, actions and commands were verified.
- **A Trivy scan result**: it didn't complete within 10 minutes because of the pacing (issue 30). The off-by-default switch, refusal while off, and audit were verified.
- **Firebird and SQL Server through the UI**: covered by the integration suite, not by UI runs.
- **Real AWS**: there is no AWS CLI or credentials on this machine, so S3 was tested against LocalStack and MinIO.

## Re-running

Scripts and the environment live outside the repo (the session scratchpad, `gcqa/`). Test containers:
`gcqa-src`, `gcqa-fresh`, `gcqa-store`, `gcqa-tiny`, `gcqa-postgres`, `gcqa-redis`, `gcqa-ntfy`,
`gcqa-app`, `gcqa-app-restored`, `gc-it-firebird`, volumes `gcqa-vol*`, network `gcqa-net`, plus the
`connectors-test` compose stack and LocalStack. They are left running so fixes can be re-tested.

---
title: HTTP API
description: "The local server's routes, for scripts and integrations."
---

# HTTP API

Every route needs the session token (cookie, `?token=` on the first page load, or
`Authorization: Bearer`) and a `localhost` Host header. Writes and WebSockets also need an allowed
Origin, except `/mcp` called by a local program with a Bearer token.

| Route                                                 | Purpose                                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /healthz`                                        | `{"ok":true}`; the only route without the token                              |
| `GET /api/meta`                                       | name, version, protocol version, data mode                                   |
| `GET /ws/state`                                       | live city stream (WebSocket, protocol v3)                                    |
| `GET /ws/terminal/:hostId`                            | interactive shell (WebSocket)                                                |
| `GET /ws/agent`                                       | approvals and the agent panel (WebSocket)                                    |
| `GET/POST/DELETE /mcp`                                | MCP endpoint for AI apps                                                     |
| `POST /api/hosts`, `POST /api/hosts/test`             | add a server, or test a draft                                                |
| `PATCH/DELETE /api/hosts/:id`                         | edit or remove a server                                                      |
| `POST /api/hosts/import-ssh-config`                   | import from `~/.ssh/config`                                                  |
| `POST /api/connect/probe`, `/trust`, `/install`       | the Connect a server steps                                                   |
| `GET/POST /api/ssh/keys`, `POST /api/ssh/keys/import` | list, create, upload keys                                                    |
| `POST /api/resources/test`                            | one real poll of a draft; adds a Doctor report when it fails                 |
| `POST /api/resources`                                 | `{ resource, secrets }`: secrets to the vault, the entry to resources.yaml   |
| `PATCH/DELETE /api/resources/:id`                     | edit (name, district, tags, new credentials) or remove                       |
| `GET /api/resources/:id/credentials`                  | which credentials are saved (`true`/`false`), never values                   |
| `GET /api/doctor`                                     | machine checks and everything in trouble                                     |
| `POST /api/doctor/resource/:id`                       | full Doctor report for a resource                                            |
| `POST /api/doctor/resource/:id/apply`                 | `{ patch }`: re-prove, then save allow-listed settings                       |
| `POST /api/doctor/host/:id`                           | full Doctor report for a server                                              |
| `GET /api/replay?at=<ms>`                             | the city at a past moment                                                    |
| `GET /api/history?target=&days=`                      | incidents and chart points                                                   |
| `GET/PUT /api/settings`                               | retention and thresholds                                                     |
| `GET /api/alerts`                                     | alert channels (secrets never returned) and Web Push devices                 |
| `POST /api/alerts/channels`, `PUT/DELETE …/:id`       | add, edit (empty secrets keep the saved ones) or remove a channel            |
| `POST /api/alerts/test`                               | `{ id }` or `{ input, id? }`: test a saved channel or an unsaved form        |
| `POST /api/alerts/push`, `DELETE …/push/:id`          | subscribe or remove a browser for Web Push                                   |
| `GET /api/threats`                                    | attack and exposure findings, worst first, and what each check could read    |
| `GET /api/threats/timeline?since=&until=`             | findings active in a time range (time travel)                                |
| `POST /api/threats/:id/acknowledge`                   | mark a finding as expected (a new account, port or login is learned)         |
| `POST /api/threats/check`                             | run every check now (security, expiry, disks, backups, packages, containers) |
| `GET /api/threats/:id/fixes`, `POST …/:id/fix`        | the fixes a finding offers; `{ fixId }` applies one (audited)                |
| `GET/POST /api/backups`, `DELETE …/:id`               | backup checks: list, add or edit, remove                                     |
| `GET /api/containers/:id`                             | latest containers (CPU, memory, restarts) and pods on a server               |
| `GET /api/containers/:hostId/:name/inspect`           | one container's details (env variable names only, secrets redacted)          |
| `GET /api/containers/:hostId/:name/logs?tail=&since=` | its last lines (`since`: 15m, 1h, 24h)                                       |
| `POST /api/containers/:hostId/:name/action`           | `{ action }`: start, stop, restart, pause, unpause; returns the verification |
| `GET /api/containers/:hostId/:name/vulnerabilities`   | the latest Trivy scan of the container's image                               |
| `GET/PUT /api/images/settings`                        | `{ enabled }`: image vulnerability scanning on or off (audited)              |
| `POST /api/images/scan`                               | start a scan round now (202; results arrive in the background)               |
| `GET /api/engines`, `POST /api/engines/check`         | engines and capabilities per server; `{ hostId? }` checks now                |
| `GET /api/changes?hostId=&hours=&since=&until=`       | what changed (observed and through GRIDCITY), newest first                   |
| `GET /api/incident?at=&minutes=&target=`              | everything recorded around a moment                                          |
| `POST /api/logs/search`                               | `{ query, since, regex, sources, hostIds }`: search logs on servers          |
| `GET/PUT /api/costs`                                  | cloud costs per AWS account; `{ enabled }` turns tracking on or off          |
| `POST /api/alerts/push/:id/test`                      | send a test push to one browser                                              |
| `GET /api/runbooks`, `POST /api/runbooks/run`         | list runbooks; run one (or a command) on chosen servers                      |
| `GET /api/audit?limit=`                               | audit log, newest first                                                      |
| `GET /api/agent/mcp-setup`                            | the Claude Code command and JSON config                                      |

The WebSocket protocol is defined with zod in
[`packages/shared/src/protocol.ts`](https://github.com/chapeee/GRIDCITY/blob/main/packages/shared/src/protocol.ts).

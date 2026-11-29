---
title: Engines
description: 'Which open-source tools each server has, what this SSH user may do with them, and how GRIDCITY uses them.'
---

# Engines

GRIDCITY does some things itself (metrics, the Doctor, security sweeps) and uses proven open-source
tools for the rest: Docker or Podman for containers, Trivy for image scanning, CrowdSec and Fail2ban
for attacks, and so on. These are **engines**. GRIDCITY keeps the interface; each engine sits
behind an adapter, and the browser and AI agents only ever see GRIDCITY's own data model.

Open the **Engines** panel from the toolbar.

## What it shows

Per server, every engine GRIDCITY can use, found over SSH every 10 minutes:

| Status        | Meaning                                                                    |
| ------------- | -------------------------------------------------------------------------- |
| active        | installed and usable by this SSH user                                      |
| no access     | installed, but this user lacks the rights it needs (the note says the fix) |
| degraded      | usable, but not fully (Trivy without a container engine to read from)      |
| error         | installed, but its check failed                                            |
| not installed | shown when Settings → Engines says so, with how to install it              |

Next to each: the version, the **capabilities** this user really has (`container.read`,
`container.write`, `image.scan`, `security.bans.read`…), and when it last worked.

**Features follow capabilities.** Container buttons appear only with `container.write`, the
Vulnerabilities tab scans only with `image.scan`, and so on. AI agents can ask the same question with
the `list_engines` MCP tool before suggesting something a server cannot do.

## Solve now

Next to an engine with a problem (**no access**, **degraded**, **error**) there is a **Solve now**
button, and **Install with AI** next to one that is not installed (except systemd and journald, which
come with the OS). It hands the problem to your [AI agent](./ai-agents.md) with what GRIDCITY knows:
the server, the engine, its status and note, the capabilities it should have and the rights they
need. The agent is asked to look first with read-only commands, explain the smallest fix before
changing anything, and not to widen access beyond what is needed. Every command it wants to run is
an approval card, as always.

- **An agent is running:** the request is sent at once, and the agent panel opens next to Engines.
- **No agent is running:** the agent panel opens with the request waiting. Press **Start** and it
  is sent as soon as the agent is ready (after sign-in if needed).
- **No agent on this machine:** use your own AI app (Claude Code, or any MCP app) with the setup at
  the bottom of the agent panel, and **Copy for another AI app** to paste the request there.

When the agent is done, press **Check now** to see the new status.

## Settings

In **Settings → Engines**:

- **Scan container images for vulnerabilities with Trivy**: off by default; see
  [Containers](./containers.md#vulnerabilities-trivy).
- **Show engines that are not installed in the Engines panel**: remembered in this browser.

## Rights, and sudo

GRIDCITY tries each engine as the SSH user, then with `sudo -n` (never with a password). Docker
needs the user in the `docker` group, or a sudo rule for `docker`. When neither works the engine is
**no access**, and the note says what to change. Nothing is installed or reconfigured by GRIDCITY.

## When a server is unreachable

Engines are optional and fail gracefully: an engine that disappears shows as such, the features
that need it step aside, and the rest of GRIDCITY keeps working. After three failed checks in a row
a server is paused for 15 minutes (**Check now** tries at once). Every status change ("Docker:
active → no access") is written to the audit log and appears in the incident timeline.

## The catalogue and licences

Click an engine name for its manifest: how GRIDCITY talks to it, its capabilities, the rights it
needs, what GRIDCITY reads through it, what it costs on the server, its security notes, licence and
install link.

| Engine     | Licence      | Used for                        |
| ---------- | ------------ | ------------------------------- |
| Docker     | Apache-2.0   | containers: read, logs, actions |
| Podman     | Apache-2.0   | containers: read, logs, actions |
| Kubernetes | Apache-2.0   | pods (read)                     |
| Trivy      | Apache-2.0   | image vulnerability scans       |
| CrowdSec   | MIT          | attack decisions (read)         |
| Fail2ban   | GPL-2.0      | bans (read)                     |
| journald   | LGPL-2.1+    | log search                      |
| systemd    | LGPL-2.1+    | services                        |
| restic     | BSD-2-Clause | backup snapshots (read)         |

GRIDCITY does not ship or link any of them: it runs the programs already installed on your servers,
as separate processes, the way you would from a shell. All are free; none needs an account or a
paid service.

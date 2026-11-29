---
title: Containers
description: 'Logs, details, start / stop / restart with verified results, and image vulnerabilities, for Docker and Podman containers on your servers.'
---

# Containers

Focus a server and click a container name in its panel. The container panel has three tabs:
**Logs**, **Details** and **Vulnerabilities**, plus the actions the container's state allows.

Everything goes over the SSH connection GRIDCITY already has, using the server's own `docker` (or
`sudo -n docker`, or `podman`). Nothing is installed on the server.

## Logs and details

- **Logs**: the last 100, 500 or 2000 lines, optionally only the last 15 minutes, hour or day, with
  timestamps. Output is capped at 2 MB.
- **Details**: id, image and image id, created and started, last exit code, restart policy,
  command, networks, published ports, mounts, Compose project and service, and the latest health
  checks.
- **Environment variables are shown by name only.** Values often hold passwords; they never leave
  the server. Labels and command arguments that look like secrets (`--password=…`, `*_TOKEN`) are
  redacted too.

## Actions, verified

Start, stop, restart, pause and resume. **Removing a container is deliberately not offered.**

- Stop, restart and pause ask once more before they run.
- After the action GRIDCITY **watches the container** until it can prove the result: the expected
  state, still there a few seconds later, a new start time for a restart, and a passing health check
  where the image has one (up to a minute). Only then is it shown as **verified**.
- Anything else is shown as **NOT verified**, with what was seen instead ("reached running but did
  not stay there: now exited"). GRIDCITY never reports success it did not observe.
- One action at a time per container. Every action is in the audit log with who asked, the engine,
  the outcome and how long it took.
- Buttons appear only where the [engine registry](./engines.md) found that this SSH user may change
  containers (`container.write`). Otherwise the panel says it is read-only and why.

AI agents use the same path through the `container_action` MCP tool: every action is an approval
card, and the answer says plainly whether it was verified.

## Vulnerabilities (Trivy)

Where [Trivy](https://trivy.dev) is installed on the server (free, Apache-2.0), GRIDCITY scans the
images of running containers for known vulnerabilities:

- **Locally.** Trivy reads the image from the server's own Docker or Podman; images are never
  pulled, uploaded or sent anywhere. Trivy downloads its vulnerability database itself.
- **Gently.** A couple of images per server every 15 minutes, one at a time, at the lowest CPU
  priority (`nice -n 19`). An image is scanned again when it changes, after a day (new CVEs), or 6
  hours after a failed scan.
- **Findings.** Critical vulnerabilities raise a _high_ finding, high ones a _medium_ finding, on
  the server (red ring, Security panel, alerts), with the worst CVEs and whether a fix is published.
  The finding ends by itself when the image is updated or the container is removed.
- **The tab** shows the counts per severity, the image's OS, how many have a fix, and the list
  (critical and high by default, or all) with the package, installed and fixed versions and a link
  to the advisory. **Scan now** starts a round at once.

**Scanning is off by default.** Switch it on in **Settings → Engines**, and off again at any time;
switching it off keeps existing findings as they were. The change is in the audit log.

Install Trivy on a server with its
[official instructions](https://trivy.dev/latest/getting-started/installation/), or press **Install
with AI** next to Trivy in the Engines panel. GRIDCITY finds it within 10 minutes (or press **Check
now** in the Engines panel).

The first scan on a server takes longer (a minute or two) while Trivy downloads its database.

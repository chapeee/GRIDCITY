---
title: What changed
description: 'Deploys, containers, ports, packages and reboots on each server, and what was done through GRIDCITY, in one list.'
---

# What changed

"What changed just before it broke?" is usually the fastest way to a cause. Open **What changed**
from the toolbar (the two arrows), pick a server or every server, and a window: 1 hour, 24 hours,
7 or 30 days.

## What is tracked

GRIDCITY compares each reading of a server with the previous one and keeps the differences for 90
days:

| Change                              | How it is seen                                                                           |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| **deployed**                        | a container with the same name now runs a different image id (`compose up` after a pull) |
| container added, removed            | from the container check, about every minute                                             |
| port opened, closed                 | listening ports reachable from outside (loopback ones are left out)                      |
| package installed, removed, changed | the installed package list, twice a day; a large upgrade is one summary line             |
| rebooted                            | the server's boot time moved (from its uptime)                                           |

Actions taken **through GRIDCITY** (container actions, commands approved for AI agents, runbooks,
fixes, server edits, engine changes) come from the audit log and are marked as such; untick
**Include actions taken through GRIDCITY** to see only what was observed on the servers.

## What it does not know

- **Nothing before tracking started.** The first reading of a server only sets the baseline; the
  panel says since when each server is tracked.
- **Not who did it.** A change observed on the server could be anyone or anything (a deploy
  pipeline, unattended upgrades, a person over SSH). Only actions through GRIDCITY have an author.
- **Not every intermediate step.** A container replaced twice between two checks is one change;
  packages are compared twice a day.
- When a reading fails (Docker unreachable, ports unreadable), nothing is recorded: an unreadable
  list is never taken as "everything removed".

## Where else it shows

- The **incident timeline** around a moment includes these changes next to status changes,
  findings and commands.
- AI agents call **`what_changed`** (MCP) with a server, a number of hours and an end time, for
  example "what changed on web-1 in the 2 hours before 14:05?".

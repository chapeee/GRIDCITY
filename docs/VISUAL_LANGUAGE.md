# Visual language

> **Rule:** every light, color, pulse and animation maps to exactly one documented data field.
> If an effect is not in this document, it should not exist. Values live in
> [`apps/web/src/design/tokens.ts`](../apps/web/src/design/tokens.ts); the mapping code is
> [`apps/web/src/world/host-visuals.ts`](../apps/web/src/world/host-visuals.ts) (unit tested).

Status: **v0.1**. Driven by live server data (or the demo fleet, always badged).

## Palette

Derived from the entrance of [myselfraj.com](https://myselfraj.com): a blue-black void, a cyan
"city of light" glow and icy text. At most **three accents**; everything else is neutral.

Text is set in the system sans-serif by default; logs, command output and keys use IBM Plex Mono
(bundled locally). Each viewer can pick a theme (Default, Sun, Galaxy, Aurora), a font, and the
background and line colours in Settings → Appearance (`apps/web/src/design/appearance.ts`). Themes change only
the neutrals below (void, base, surface, grid, line); the three accents never change, so a status
reads the same in every theme.

| Token                  | Value                   | Used for                                              |
| ---------------------- | ----------------------- | ----------------------------------------------------- |
| `accents.online`       | `#8fe3ff`               | Healthy host glow                                     |
| `accents.degraded`     | `#ffc22d`               | Host over a threshold; disk arcs over limit           |
| `accents.alert`        | `#ff3b30`               | 2D only: errors, host-key refusals, protocol mismatch |
| `neutrals.void`        | `#020406`               | Fog, far background                                   |
| `neutrals.base`        | `#050708`               | Scene clear color, page background                    |
| `neutrals.surface`     | `#0b1316`               | HUD and palette panels                                |
| `neutrals.grid`        | `#0b1f29`               | Floor grid, dark tower volumes, empty disk track      |
| `neutrals.gridSection` | `#123544`               | Every fourth floor line (tower slot pitch)            |
| `neutrals.line`        | `rgba(143,227,255,0.2)` | Hairlines, panel borders, district outlines           |
| `neutrals.muted`       | `#4d5759`               | Unknown status, stale/frozen elements, secondary text |
| `neutrals.text`        | `#d8f3fb`               | Primary text                                          |
| `neutrals.textBright`  | `#eef9ff`               | Emphasized numbers                                    |

## Host encodings (towers)

Tower **geometry is fixed**: every tower is the same box. Height and shape never change with
metrics, so spatial memory stays stable. Data is expressed through light only.

| Effect                     | Data field                                | Mapping                                                                                                                                               | When the field is `null` |
| -------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Edge glow color            | `HostState.status`                        | `online` → online accent · `degraded` → degraded accent · `unknown` → faint muted outline · `offline` → none                                          | n/a (status always set)  |
| Edge pulse speed           | `HostState.cpuPercent`                    | Linear, 0 % → 0.2 Hz, 100 % → 2.0 Hz. Brightness swings ±28 %. Towers are phase-offset so they never pulse in sync.                                   | Steady glow, no pulse    |
| Memory bands (fill upward) | `HostState.memory.usedBytes / totalBytes` | 10 thin strips on the side faces; lit (in the status color) = `round(ratio × 10)`, the rest faintly visible                                           | No strips drawn          |
| Base ring arcs             | `HostState.disks[]`                       | One arc per disk, filled clockwise by `used / total`. Max 4 arcs: the **fullest** 4 disks, ordered by mount path                                      | No ring                  |
| Arc color                  | disk `used / total` vs threshold          | Status color normally; degraded accent above `diskDegradedPercent`                                                                                    | —                        |
| Rising particles           | `Σ HostState.network[].rx + tx` (B/s)     | Log scale: none below 1 KiB/s, max rate (24 /s) at 100 MiB/s. Each particle rises for 2.6 s.                                                          | No particles             |
| Name label                 | `Host.name`                               | Text above the tower                                                                                                                                  | —                        |
| Caption (second line)      | status / staleness                        | Degraded → `statusReason` in the degraded accent · stale → "last seen _N_ ago" · offline → "offline · last seen" · unknown → "waiting for first poll" | —                        |
| Label tone                 | status / staleness                        | Dim (muted) for offline, unknown and stale hosts                                                                                                      | —                        |
| Trouble beacon             | `HostState.status`                        | `degraded` (live, not stale) → a soft, static amber shaft of light above the building, visible from anywhere in the city. Offline stays dark.         | n/a                      |

Buildings are shaded as volumes: the dark body is darker at the foot, a little lighter at the
top, with a lighter roof. This is shape only, neutral and far below the bloom threshold; it is the
same for every building and never changes with data.

### Truth states (override everything above)

| State     | Trigger                                                                     | Look                                                                                                                                                    |
| --------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offline` | `status === 'offline'`                                                      | Dark volume. **No emissive light, no motion**, no ring, no particles. Metrics are unknown, so the HUD shows dashes.                                     |
| Stale     | `stale === true` **or** `lastSeenAt` older than 3 polls on the client clock | Saturation 15 %, **all motion frozen** (pulse and particles hold the frame they froze on), caption "last seen _N_ ago". Last known values stay visible. |
| `unknown` | `status === 'unknown'` (never polled)                                       | Faint muted outline only: no bands, no ring, no pulse, no particles. Reads as "present, not measured".                                                  |

An offline or stale server must never look operational. The client recomputes staleness every
second from `lastSeenAt`, so towers freeze even if the server itself stops sending.

### Attack ring (any building)

| Element     | Driven by                                   | Look                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Attack ring | worst open security finding of the building | **High / critical** (alert accent, the only 3D use of it: someone is attacking this building): a small diamond flashes above the roof, a red band strikes down the building from roof to ground, then a ring spreads from the base and fades; it repeats (every 1.4 s for critical, 2.4 s for high, each building at its own moment), and a steady ring stays at the base. Everything stays inside the building's own slot. **Medium**: a thin, still amber ring. Low: nothing. Hidden in time travel (live findings never mix with the past); in lite mode only the diamond and the steady ring show. |

## Resource encodings (databases, RDS, buckets)

Mapping code: [`apps/web/src/world/resource-visuals.ts`](../apps/web/src/world/resource-visuals.ts)
(unit tested); shapes: [`building-geometry.ts`](../apps/web/src/world/building-geometry.ts). Each
kind has one **fixed shape**, so the kind reads at a glance and never changes with data. Same
palette, same three accents, same truth states as towers (offline dark and still, stale grey and
frozen, unknown a faint outline). They share districts and the sticky slot layout with hosts.

| Kind                                                   | Shape                                              |
| ------------------------------------------------------ | -------------------------------------------------- |
| PostgreSQL, MySQL/MariaDB, MongoDB, SQL Server, SQLite | **Drum**: 3 stacked discs                          |
| Redis                                                  | **Hexagonal prism**, half a tower high             |
| AWS RDS instance                                       | **Caged drum**: 4 discs inside a thin static frame |
| S3-compatible bucket                                   | **Warehouse**: low wide slab, 5 × 2 roof cells     |

| Effect                    | Data field                              | Mapping                                                                                                                     | When `null`  |
| ------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Edge glow color           | `ResourceState.status`                  | Same as towers (rims of each disc, prism corners and rims, slab edges)                                                      | n/a          |
| Pulse speed (drum, prism) | `gauges.opsPerSec`                      | Log scale: ≤ 1 op/s → 0.2 Hz, 10 000 op/s → 2.0 Hz (same range as CPU)                                                      | Steady glow  |
| Pulse speed (caged drum)  | `gauges.cpuPercent` (CloudWatch)        | Linear, like a host's CPU                                                                                                   | Steady glow  |
| Pulse (warehouse)         | none                                    | Storage has no "load": buckets never pulse                                                                                  | —            |
| Lit discs / strips        | `gauges.connections.used / max`         | Drum: one disc per third, lit bottom-up; prism: 6 strips. RDS reports no maximum, so it has none                            | No discs lit |
| Roof cells (warehouse)    | `gauges.storage.usedBytes`              | Log scale, 1 KiB → 0 cells, 10 TiB → 10 cells (front-left first; at least 1 once anything is stored)                        | No cells     |
| Base ring (one arc)       | `gauges.storage.usedBytes / totalBytes` | Only when a limit exists: Redis `maxmemory`, RDS allocated storage. Amber exactly when the server's storage rule fired      | No ring      |
| Rising particles          | `gauges.growthBytesPerHour` (buckets)   | Positive growth only, log scale 1 MiB/h → none, 100 GiB/h → max rate. Shrinking or capped counts: none                      | No particles |
| Name label                | `Resource.name`                         | Text above the building                                                                                                     | —            |
| Caption                   | status / staleness / `Resource.engine`  | Healthy → engine ("PostgreSQL", "RDS · mysql", "S3 · R2"); degraded → reason (amber); stale and offline as towers           | —            |
| Cage (RDS only)           | none (kind marker)                      | Thin static frame in `neutrals.gridSection`. Never lit, never animated: an offline instance is a dark drum in a faint frame | —            |

Degraded rules (server, [`resource-status.ts`](../packages/shared/src/resource-status.ts)):
connections > 90 % of max, replica lag > 30 s, slow queries for 3 polls in a row, cache hit < 90 %
(judged only with ≥ 100 reads in the poll), storage > 90 % of a known limit, RDS CPU > 90 % for
3 polls, or a connector warning (replica link down, replication stopped, instance rebooting). All
configurable in `resources.yaml`. Stale: no data for 3 of that resource's own poll intervals.
CloudWatch datapoints keep their own timestamp, so old metrics freeze instead of looking live.

The resource HUD lists every metric the connector reported (dashes for unknown, "≥ N" when a
bucket count was capped) and one sparkline of the value that drives the building's light. It has
no "Jack in": Enter on a resource says there is no shell.

### Probes and load balancers

| Kind              | Shape                                                                    |
| ----------------- | ------------------------------------------------------------------------ |
| HTTP or TCP probe | **Beacon**: a thin spire, taller than a tower, watching from the edge    |
| AWS load balancer | **Gate**: a low wide slab the traffic passes through, 6 horizontal bands |

| Effect               | Data field                       | Mapping                                                                                           | When `null`  |
| -------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------- | ------------ |
| Pulse speed (beacon) | `gauges.latencyMs`               | Log scale: ≤ 20 ms → 0.2 Hz, 3 000 ms → 2.0 Hz. A slow endpoint pulses fast                       | Steady glow  |
| Pulse speed (gate)   | `gauges.opsPerSec` (requests/s)  | Same log scale as drums                                                                           | Steady glow  |
| Lit bands (gate)     | `gauges.targets.healthy / total` | round(share × 6) bands lit bottom-up; every target healthy = all six                              | No bands lit |
| Caption              | status / `Resource.engine`       | "HTTPS", "TCP · TLS", "ALB"; degraded → reason ("slow: 2100 ms", "certificate expires in 5 days") | —            |

Degraded rules for probes and balancers (`resource-status.ts`): latency > 1 500 ms, certificate
expiring within 14 days (or expired), any unhealthy target, a connector warning ("certificate not
trusted", "12 ELB 5xx/min"). Offline: a refused connection, a timeout, an unexpected HTTP status,
a body or banner that does not match.

## Topology (links)

Mapping code: [`apps/web/src/world/TopologyLinks.tsx`](../apps/web/src/world/TopologyLinks.tsx).
A link is a line of light on the floor between two buildings, drawn in `neutrals.gridSection`
(brightened) and never in an accent, so links never compete with status. Pulses travel along it
**from the user to the used**: a web server's link to its database flows toward the database.

| Effect              | Data field                      | Mapping                                                                                      |
| ------------------- | ------------------------------- | -------------------------------------------------------------------------------------------- |
| Line strength       | `Link.kind`                     | observed 0.55, balances 0.6, probes 0.35, declared 0.3 (a plan is fainter than a fact)       |
| Flow                | `Link.kind`                     | Pulses move on observed, balances and probes links; declared links drift slowly; lite: still |
| Sideways bow        | `Link.kind`                     | Observed links bow one way, balances the other, so two links between a pair never overlap    |
| Brightness on focus | focused building                | Links touching the focused building turn `accents.online` and full strength; others fade     |
| Presence            | `Link.lastSeenAt` (server-side) | Observed links disappear after 4 discovery rounds without the connection                     |

Links are never inferred from names or districts: an observed link needs a real established
connection whose peer address and port belong to another building.

## Districts

A district is a low raised plate holding any mix of buildings. Its label is clickable: the camera
frames the plate and the district panel opens (counts per status, members, links across its
border). The panel's status dot is the worst status among members (offline > degraded > unknown >
online).

The plate's rim and corner brackets are the district's only light, and they encode one thing:

| Plate edge | Members                                                |
| ---------- | ------------------------------------------------------ |
| Amber      | At least one member is degraded or offline             |
| Cyan       | Otherwise, at least one live (not stale) member online |
| Muted      | Nothing measured yet, only stale members, or empty     |

Stale members never count as online: their data is old.

## World

| Effect           | Driven by          | Notes                                                                                |
| ---------------- | ------------------ | ------------------------------------------------------------------------------------ |
| District plate   | `Host.district`    | One per distinct label, sorted by name; edge tone as in Districts.                   |
| District label   | `Host.district`    | Name in capitals, floating low in front of the district.                             |
| Tower position   | Sticky layout slot | Not data. A host keeps its slot; new hosts take the lowest free slot.                |
| Fog, grid floor  | none (atmosphere)  | Static; never animated.                                                              |
| Sky dome, stars  | none (atmosphere)  | Static. Stars are seeded, so the sky is the same on every load. Lite mode: no stars. |
| Floor reflection | none (atmosphere)  | The city's own light, softly mirrored. Off in lite mode.                             |
| Bloom, vignette  | none (atmosphere)  | Off in lite mode.                                                                    |

## 2D layer

| Element                | Driven by                                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status dot             | status / staleness                            | Online/degraded: filled accent with glow · offline: dark ring · unknown: dashed ring · stale: grey                                                                                                                                                                                                                                                                                                              |
| HUD left border        | status / staleness                            | Accent for online/degraded, muted otherwise                                                                                                                                                                                                                                                                                                                                                                     |
| HUD frozen look        | staleness                                     | Whole panel greyscale, reason reads "Data frozen · last seen _N_ ago"                                                                                                                                                                                                                                                                                                                                           |
| Sparklines             | last 90 polls of CPU %, memory %, network B/s | Gaps where values were unknown; status color, grey when stale                                                                                                                                                                                                                                                                                                                                                   |
| Disk bars              | disk `used / total`                           | Degraded accent above the disk threshold                                                                                                                                                                                                                                                                                                                                                                        |
| Error line             | `HostState.error`                             | Alert accent                                                                                                                                                                                                                                                                                                                                                                                                    |
| Host key refusal panel | `hostKeyRefused` (reason, fingerprint)        | Alert-accent box in the HUD: "Unknown host key" or "Host key CHANGED", the SHA256 fingerprint and the safe next step. Clears once the host is reachable.                                                                                                                                                                                                                                                        |
| Connection banner      | browser ↔ server link                         | Alert banner while reconnecting ("hosts freeze as data goes stale") or when the session expired. Nothing while connected.                                                                                                                                                                                                                                                                                       |
| Config error banner    | server `error` message                        | Alert banner with the hosts.yaml problems; the last valid fleet keeps running.                                                                                                                                                                                                                                                                                                                                  |
| History timeline       | status transitions (`status_events`)          | One strip over the chosen range: amber segment = degraded ("over a threshold"), dark segment with alert-accent edges = offline, plain track = online or no record. Never interpolated.                                                                                                                                                                                                                          |
| History charts         | stored metric buckets (`metric_samples`)      | CPU, memory, fullest disk (0–100 %) and network over the range, in the online accent; **gaps where no data was stored** (offline, app not running), never drawn as zero. A dashed degraded-accent line marks the host's own warning threshold.                                                                                                                                                                  |
| Incident list          | incidents (degraded / offline periods)        | "overloaded" (degraded accent) or "offline" (alert accent), the reason when it started, start time, duration or "ongoing".                                                                                                                                                                                                                                                                                      |
| Connect a resource     | dialog state                                  | Kind tiles, then a short form. **Test connection** result: online-accent border "Connected" with what was read, or alert-accent border "Test failed" with the reason and the Doctor. A degraded-accent hint warns when a host is "localhost" and the app runs in a container (there "localhost" is the container itself).                                                                                       |
| Settings panel         | app settings + hosts.yaml thresholds          | Retention days and the file-wide warning thresholds. Read-only with demo data ("DEMO DATA" note).                                                                                                                                                                                                                                                                                                               |
| Edit dialog            | one host in hosts.yaml                        | Name, district, tags and the host's own warning thresholds (placeholders show the defaults). Real mode only.                                                                                                                                                                                                                                                                                                    |
| "Own warnings" line    | `Host.thresholds`                             | In the HUD, only when the host overrides a threshold. Its disk arcs and bars use the host's own disk threshold.                                                                                                                                                                                                                                                                                                 |
| Empty city panel       | real mode with zero hosts                     | Where hosts.yaml is, a one-click import from ~/.ssh/config, and the known_hosts requirement.                                                                                                                                                                                                                                                                                                                    |
| Fleet pulse            | status of every host and resource             | Next to the project name: one count per status in its accent (online glow, degraded amber, offline alert-ring, unknown muted). Degraded-accent border while anything is in trouble; a click opens the Doctor.                                                                                                                                                                                                   |
| Top toolbar            | which panel is open                           | Top right: Connect (online accent fill), then Doctor, Time travel, History, Runbooks, Audit, AI, then Alerts and Settings. The open panel's button has an online-accent underline; opening one closes the other side panels. The bell is online accent when alerts reach someone, muted with an amber dot when none do.                                                                                         |
| Alerts settings        | alert channels + Web Push devices             | Each channel row has an online-accent left edge (muted while paused), chips for the events it hears (offline alert, degraded amber, recovered online) and its last delivery or last error (alert accent).                                                                                                                                                                                                       |
| Building names         | `label` / id                                  | Dark outline and drawn above the city, so a building in front never hides a name. Names longer than 16 characters keep their start and end ("media-1794…86338"); the HUD shows the full name.                                                                                                                                                                                                                   |
| Security panel         | security findings and check coverage          | Alert-accent top edge. Chips per severity (critical filled alert, high alert outline, medium amber, low muted). Each finding: severity chip, title, building, detector, age, and "blocked" (online accent) or "not blocked" (alert) when known; open for details, what to do, Mark as expected. "What was checked" lists servers check by check and resources as one summary line; what could not run is amber. |
| HUD security section   | open findings of the focused building         | Alert-bordered box under the Doctor line, up to four findings with severity chips, and a link to the Security panel. Absent when there are none.                                                                                                                                                                                                                                                                |
| Toolbar shield         | open findings                                 | Alert accent with a count of high and critical findings; amber with a count when only medium or low ones are open; plain otherwise.                                                                                                                                                                                                                                                                             |
| Timeline attack bars   | findings active in the replayed range         | Thin bars above the incident strip, from first seen to resolved (or now): alert accent for high/critical, amber for medium. Under the track, "Under attack then" lists what was attacked at the chosen moment.                                                                                                                                                                                                  |
| Upcoming panel         | dated items and maintenance findings          | Amber top edge. Calendar rows with a left edge by status: online accent (fine), amber (this month), alert (this week or overdue), muted (unknown). Toolbar calendar is amber with a count while maintenance findings are open.                                                                                                                                                                                  |
| Fix confirmation       | a fix the user chose                          | Alert-bordered box with the exact command in monospace and "Yes, run it"; the result below in the online accent (done) or alert accent (failed, with output).                                                                                                                                                                                                                                                   |
| Incident timeline      | recorded events around a moment               | Rows by time with a left edge: alert (offline, high/critical finding), amber (degraded, medium), online accent (recovered, ended); the chosen moment is lightly highlighted.                                                                                                                                                                                                                                    |
| Log search             | matches per server                            | Monospace lines, source in muted text, the match highlighted in amber.                                                                                                                                                                                                                                                                                                                                          |
| Cloud costs            | Cost Explorer reports                         | Two totals, 30 daily bars and a bar per service, all in the online accent; spikes appear as findings, not colours.                                                                                                                                                                                                                                                                                              |

## UI state effects (not data)

- **Show building highlight**: after "Show building" (Security panel, time travel), a white column of light rises around the building and two rings ripple out from its base for about two seconds. Neutral bright text color: it marks which building is meant and never encodes data.

These show _what the user is doing_, never host health.

| Effect                       | Trigger                                                | Notes                                                                                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Camera fly-to (900 ms)       | Focus a host (click, Tab, palette)                     | `expo.inOut`; instant with `prefers-reduced-motion`. Tower is framed left of center to make room for the HUD.                                                                                                                                                            |
| Return flight (700 ms)       | Escape                                                 |                                                                                                                                                                                                                                                                          |
| HUD unfold (220 ms)          | Focus a host                                           |                                                                                                                                                                                                                                                                          |
| Focus ring                   | A host is focused                                      | Thin neutral (text-bright) ring on the floor just outside the disk ring. Host labels hide while focused; the HUD names the host.                                                                                                                                         |
| Jack-in dive (450 ms)        | Enter / "Jack in" on a reachable host                  | Camera plunges through the tower (`power4.in`), grid lines rush outward and the city dissolves into them, chromatic aberration ramps up. Any key or click skips it. The HUD folds away. Instant with `prefers-reduced-motion`.                                           |
| Surfacing (450 ms)           | Ctrl+Shift+X, "Back to the city", or the shell exiting | The reverse: aberration fades, grid recedes, camera returns to the focus view.                                                                                                                                                                                           |
| Chromatic aberration         | jack-in transition only                                | Zero at all other times.                                                                                                                                                                                                                                                 |
| Terminal status badge        | terminal connection                                    | connecting · connected (online accent) · session ended · disconnected / failed (alert accent) · demo data (neutral).                                                                                                                                                     |
| Intro (≈ 3.8 s, first visit) | page load, until seen once                             | A glowing lens opens and swallows the screen ("entering the machine"), then the camera descends onto the city. Towers are not staged: they start as unknown outlines and light up only as real connections succeed. Any key or click skips; replayable from the palette. |
| Ambient mode                 | A key or palette                                       | Calm 3.2 s flights (`sine.inOut`) between hosts that need attention (offline, degraded, stale), 12 s each, with a slow orbit; slow orbit of the whole city when all is healthy. "AMBIENT" badge. Esc or grabbing the camera stops it.                                    |
| Audit log panel              | palette                                                | Append-only server trail; refusals and lost connections in the alert accent. States that keystrokes are not recorded.                                                                                                                                                    |
| "DEMO DATA" badge            | `hello.dataMode === 'demo'`                            | Permanent while in demo mode. Covers demo hosts and demo resources alike.                                                                                                                                                                                                |

## Time travel (replay)

While the timeline is open, the whole city shows one recorded moment instead of live data: same
encodings, fed from the stored 30-second buckets (CPU pulse, memory bands from memory %, one disk
arc for the fullest disk, particles from total traffic) and recorded status transitions. Hosts not
measured at that moment are unknown (faint outline). The timeline is framed in the degraded accent
with a **REPLAY** badge, incidents are marked on its track (amber degraded, red offline), and the
live root-cause banner is hidden. Nothing live and nothing replayed are ever shown together.

## Doctor and blast radius (2D)

The HUD of an offline building shows the Doctor's hint in a degraded-accent frame, and a muted
"Blast radius" line: how many buildings depend on it. When two or more failures cascade, a banner
framed in the alert accent names the likely root cause. In the Doctor, the ladder marks each rung
with a left rule: cyan worked, amber warning, red failed, muted skipped. Proven fixes have a cyan
rule, lower-security ones amber.

## Decided (Phase 1 defaults, open to change)

- An offline host with a connection error has **no** 3D marker: the tower stays dark (truth
  first) and the error appears in the HUD in the alert accent.
- Swap has no 3D encoding; it is shown in the HUD only.

# Network status (`/status`)

`/status` shows how the LoCoMesh Meshtastic network around Charleston is doing
right now: which fixed infrastructure is being heard, which gateways are
uploading, how busy the channel is, and which nodes were heard in the last day.

The page itself is static like the rest of the site. Its numbers come from the
**status service** (`services/status`), a small always-on collector that nginx
reaches at `/api/status/`.

```
nodes on the mesh ── RF ──► gateways (members' nodes with MQTT uplink)
                                │  upload to the LoCoMesh MQTT server
                                ▼
                       mqtt.locomesh.cc:8883 (TLS)
                                │  read-only login `chsmesh-status`
                                ▼
                 services/status ── /data/status-state.json (7 days)
                                │  GET /api/status/summary
                                ▼
                     nginx ──► /status page (fetches every 60 s)
```

## What it shows

| Section | Source |
| --- | --- |
| Nodes heard (24 h) | Any packet a gateway uploaded from the node. The count covers every node; the list and map show the most recently heard 1,000 (`STATUS_MAX_SNAPSHOT_NODES`), listed sites always included |
| Infrastructure up | Sites in `services/status/infrastructure.json`. *Up* = heard in the last 6 h, *stale* = within 24 h, *down* = longer ago. *Unseen* (shown as "Not yet seen") = never heard and added to the list less than 7 days ago; after that a never-heard site is *down*. Unseen sites are left out of the headline count (`infrastructureUnseen` in the totals). Heard means its own packet was uploaded, it uploaded as a gateway, or it relayed a packet (its last ID byte in the relay field, credited when no other site, or node heard or uploading as a gateway in the last 24 h, shares that byte, not counting the uploading gateway and the packet's sender, which cannot be the relay. When several share it, the credit goes to the only one whose own packets that same gateway uploaded at 0 hops in the last 6 h, unless another of them might also be one hop from that gateway (heard by it in the last 24 h directly, or with an unknown hop count); otherwise nobody is credited. A relay credit only counts as heard, it never adds a gateway link) |
| Last 7 days bars | One 3-hour block each, filled when the site was heard |
| Channel busy | `channelUtilization` from nodes' own device telemetry on LongFast (median of reports in the last 2 h; per site in the table) |
| Activity | Packets per hour, each packet counted once however many gateways uploaded it |
| Hops travelled | `hop_start - hop_limit` when a gateway heard the packet |
| Map | Positions from LongFast position packets and map reports, rounded to 2 decimal places (about 1 km). A position outside the region (`STATUS_POSITION_BOUNDS`) is not kept. Routers and MQTT gateways whose owners opted in (`services/status/site-locations.json`, `sites` in the snapshot) are drawn at that approximate spot even when quiet: a square for a router, a smaller dot for a gateway, a router that is also a gateway (listed as `both`, or uploading to MQTT in the last 24 h) gets a gateway badge, and a dashed circle shows the area the spot was rounded from. A listed node is not drawn a second time from its own position |
| Gateways | Nodes that uploaded in the last 24 h; online = within 30 min |

Known limit of the relay credit: the relay field carries only one byte, so a
site can be credited for a relay that another node sent. That needs a node
with the same last byte whose relays reach a gateway while none of its own
packets have been uploaded for 24 h. A site that is down could then show as up.
Two sites that share a last byte are credited for relaying each other's
packets, and otherwise only when the one-hop evidence above picks one of them.

## Privacy

- Only **LongFast** is decoded, with the public default key. Packets on every other
  channel (LoCo-Chat, private channels) are counted in the totals, and channel
  names are neither published nor stored.
- **Message text is never stored or published**, only counted.
- Positions are rounded to about 1 km before they are stored.
  `infrastructure.json` never lists coordinates; a site appears on the map only
  if the node broadcasts its own position, or if its owner opted in to an
  approximate spot in `site-locations.json` (below). Nobody else's node is
  placed from that list, and its coordinates are rounded to 2 decimal places
  (about 1 km) or coarser whatever the file says.
- Broker usernames never appear. Gateways are shown by node name.
- Node names and IDs are shown; they are already public on LongFast and the
  public MQTT maps.

The snapshot states its own scope: a node shows up only if at least one gateway
uploading to the LoCoMesh MQTT server hears it.

## Node data is self-reported and unauthenticated

Everything on the page except the infrastructure list comes from packets that
gateways upload to the broker. Meshtastic packets on LongFast are encrypted
with a key everyone has, and nothing signs them: anyone on the mesh, or anyone
who can publish to the broker, can send a packet claiming any node ID, name,
role, hardware, position, hop count or uploading gateway. The page reports what
was claimed; it cannot confirm who sent it. Do not treat a name, a position or
an "up" status as proof of anything.

The service limits what forged traffic can do:

- **Listed sites keep their configured name.** A site in `infrastructure.json`
  is shown under the `name` given there, in the infrastructure table, the
  gateway list, the node list and the map, whatever name packets from its ID
  carry. Its status, role, channel load and position still come from the mesh.
- **Names are cleaned.** Control characters and Unicode bidi controls
  (overrides, embeddings, isolates, direction marks) are removed from long and
  short names, which are cut to 40 and 8 characters. The page also inserts
  names as text, never as HTML.
- **Positions must be in the region.** A position is kept only if it is a valid
  coordinate inside `STATUS_POSITION_BOUNDS` (by default South Carolina and the
  neighboring coast, Savannah to Wilmington). Anything else is ignored and the
  node keeps its last accepted position.
- **State is capped.** At most `STATUS_MAX_NODES` nodes and
  `STATUS_MAX_GATEWAYS` gateways are tracked. When a table is full the least
  recently heard entry is dropped to make room; listed sites are never
  dropped. Each node keeps at most 32 gateway links, and at most 20,000 packet
  IDs are remembered for de-duplication. Saved state is cut to the same limits
  when it is loaded, and every saved node and gateway is checked again field
  by field (names, positions, roles, hardware, telemetry, links and upload
  counts), with anything unusable dropped. A flood of forged node IDs can therefore push real,
  quiet nodes off the list until they are heard again, but it cannot grow
  memory, the state file or the response without limit.
- **Broker packets are capped.** A packet declaring more than
  `STATUS_MQTT_MAX_PACKET_BYTES` is never held in memory: its bytes are
  dropped as they arrive and the connection carries on with the next packet.
  The connection is not dropped, so a retained oversized message cannot keep
  the collector reconnecting. Skipped packets are counted (`oversized` in
  `/healthz`) and logged at most once a minute, by size only.

## Configuration

The service reads only these variables. In every compose file they are passed
individually, so the service never sees the submissions service's secrets.

| Variable | Default | |
| --- | --- | --- |
| `STATUS_MQTT_PASSWORD` | *(empty)* | Password for the read-only broker login. Empty = the service runs but stays disconnected and serves an empty snapshot. **Secret**: in production a Komodo Variable. |
| `STATUS_MQTT_USERNAME` | `chsmesh-status` | Broker login (read access to `msh/US/SC/LoCo/#` only) |
| `STATUS_MQTT_URL` | `mqtts://mqtt.locomesh.cc:8883` | Must be `mqtts://` (TLS). `mqtt://` is refused unless `STATUS_MQTT_ALLOW_PLAINTEXT=1`. Any other scheme (`ssl://`, `tls://`, a typo) is an error: the service logs it, stays disconnected and never sends the password |
| `STATUS_MQTT_ALLOW_PLAINTEXT` | *(unset)* | Set to `1` to allow an `mqtt://` URL. The password is then sent unencrypted, so use it only for a broker on the same host or a trusted private network (local development). Any other value leaves plaintext refused |
| `STATUS_MQTT_MAX_PACKET_BYTES` | `1048576` | Largest MQTT packet accepted from the broker (1 MiB). Gateway uploads are under 1 KB; the room is for feeder `nodedb` reports, which list up to 1,000 nodes as JSON. A larger packet is skipped unread and counted, and the connection stays up |
| `STATUS_MQTT_ROOT` | `msh/US/SC/LoCo` | Topic root to follow |
| `STATUS_FEED_TOPICS` | *(empty = off)* | Comma-separated LoCoMesh feeder report topics, e.g. `locomesh/feed/+/rx,locomesh/feed/+/nodedb`. A feeder's over-the-air reception of an infrastructure site (not `via_mqtt`, and with an SNR/RSSI) counts as heard for its status and activity, labelled "heard by a feeder". Helps routers with "OK to MQTT" off, whose own packets gateways never upload. Each reception is dated by the feeder's own timestamp, so reports a feeder saved while offline and sent later do not count as heard now; a report with no timestamp is ignored. Nothing else from the reports is kept. A malformed topic filter is ignored with a warning in the log. The broker login needs read access: `topic read locomesh/feed/+/rx` and `topic read locomesh/feed/+/nodedb` in the ACL. |
| `STATUS_MAX_NODES` | `5000` | Most nodes tracked at once (7 days of history). Full = the least recently heard node that is not a listed site is dropped |
| `STATUS_MAX_GATEWAYS` | `500` | Most gateways tracked at once, same rule |
| `STATUS_MAX_SNAPSHOT_NODES` | `1000` | Most nodes listed in the public JSON (`nodes`), most recently heard first, listed sites always included. `totals.activeNodes` still counts all of them and `totals.nodesListed` says how many are listed |
| `STATUS_POSITION_BOUNDS` | `30.5,-83.5,35.5,-77.5` | Region a position must be in to be kept: `south,west,north,east` in degrees. `off` keeps any valid coordinate |
| `STATUS_DATA_DIR` | `/data` | Where state is saved every 5 minutes and on shutdown |
| `PORT` | `3001` | |

A limit set to something unusable (not a positive whole number, or bounds that
are not four numbers in order) is ignored with a warning in the log and the
default applies. The compose files pass each variable by name, so a variable
set in `.env` reaches the service only if the compose file lists it.

State lives in the `status-data` named volume, so history survives restarts
and redeploys. Losing it empties the charts until new uploads arrive, and
resets every site that is not currently heard to "Not yet seen" for 7 days
before it shows as down again.

The state file carries a format version (`SAVED_STATE_VERSION` in
`store.mjs`). A file of any other version is not loaded: the service logs
that it is starting fresh, and the next save replaces the file. Whoever
changes the saved shape bumps the version and converts the older version in
`load()`, so the formats still accepted are listed in one place.

### Adding or renaming infrastructure

Edit `services/status/infrastructure.json`: `id` is the Meshtastic node ID
(`!xxxxxxxx`), `name` and `area` are the public labels. Never add coordinates
(a test enforces this). Rebuild and redeploy the status image. A site the
collector has already heard as an ordinary node keeps that history; one it has
never heard reads "Not yet seen" for 7 days, then "Down".
Removing a site drops its saved last-heard times and activity at the next
start. If the file cannot be read, or has no `sites` list, no infrastructure
is listed and the service log says so.

### Showing a router or gateway at an approximate location

Only the node's owner adds it, by pull request to
`services/status/site-locations.json` (the list ships empty):

```json
{ "id": "!xxxxxxxx", "kind": "router", "lat": 32.78, "lon": -79.93, "precision": 2 }
```

- `kind` is `router`, `gateway` (an MQTT gateway) or `both`.
- `precision` is the number of decimal places kept: `2` (about 1 km, the
  default and the finest allowed) or `1` (about 11 km). Write `lat`/`lon`
  already rounded to it; a test fails on finer coordinates or extra fields.
- An entry with a bad id or kind, or outside the region, is ignored with a
  warning in the service log.
- The spot is labelled with the site's name from `infrastructure.json`, or
  else the node ID. The name the node broadcasts is never used, because anyone
  can broadcast any name.
- A listed node is kept however long it stays quiet. It reads "Down" after
  24 h without being heard. One the collector has never heard reads "Not yet
  seen" for 7 days, then "Down".

Rebuild and redeploy the status image. Removing the entry removes the spot.

## Endpoints

| Path | |
| --- | --- |
| `GET /api/status/summary` | Public JSON snapshot (built and serialized once per 15 s in the service, `max-age=30` for browsers) |
| `GET /healthz` | `{ ok, mqtt: connected \| connecting \| disabled, messages, decodeErrors, oversized, feeds: { enabled, topics, messages, errors } }` (not exposed through nginx) |

Either route answers `500 {"error":"internal error"}` if building the answer
throws (a bug in the service); the error is logged at most once a minute and
the service keeps running.

## Development

```bash
npm run test:status                       # service tests (Node 22, no install needed)
STATUS_MQTT_PASSWORD=... STATUS_DATA_DIR=/tmp/status node services/status/server.mjs
curl -s localhost:3001/api/status/summary | head -c 600
```

To run against a local broker without TLS, set
`STATUS_MQTT_URL=mqtt://127.0.0.1:1883` together with
`STATUS_MQTT_ALLOW_PLAINTEXT=1`. The tests' fake broker is reached the same
way, through the subscriber's `allowPlaintext` option.

`docker compose up --build` runs the site, submissions and status together;
set `STATUS_MQTT_PASSWORD` in `.env` to connect.

The service has no dependencies: `services/status/mqtt.mjs` is a minimal MQTT
3.1.1 subscriber and `services/status/mesh.mjs` decodes just the Meshtastic
protobuf messages it needs, with `hardware.mjs` mapping Meshtastic hardware
model numbers to names. `store.mjs` keeps the rolling state (ingest, relay
credit, retention, and the saved-state format: `serialize()` and `load()`).
`server.mjs` wires the parts together and owns the I/O: settings, the
state file (`createPersistence`), MQTT dispatch and HTTP. `summary.mjs` builds the public
snapshot from that state (`buildSnapshot`), with the rows of each list and
the site status rules. Pure helpers: `sanitize.mjs` checks ids, names,
positions and topics, `links.mjs` holds the gateway-link and relay-credit
rules, `traffic.mjs` counts each packet once however many gateways upload it,
in hourly buckets (`time.mjs` holds the time units, `hourStart` and the
3-hour activity `blockStart`), and
`locations.mjs` checks both site lists (`cleanInfrastructure` for
`infrastructure.json`, `cleanLocations` for `site-locations.json`); the store
is given both raw and checks them when it is created; the site shapes
(`InfrastructureSite`, `SiteLocation`) are declared there too. `types.mjs`
holds the other shared data types (`MeshNode`, `Gateway`, `StoreOptions`)
for the type check only. `server.mjs` types the summary as the
status page's `Summary` (`src/client/statusSummary.ts`), so `npm run check`
fails if the two drift apart. A new module must also be added to the `COPY` line in
`services/status/Dockerfile`. `test/status/fixtures.json` holds real
ServiceEnvelopes generated with `@meshtastic/protobufs` 2.8.0, and
`test/status/tls/` a self-signed certificate for `localhost`, made only for
the test that connects over TLS.

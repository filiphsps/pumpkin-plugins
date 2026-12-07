# Distant Horizons Support API

`@pumpkin-plugins/distant-horizons-support-api` lets your plugin restrict the Distant Horizons LODs
that [Distant Horizons Support](../../../../packages/distant-horizons-support-pumpkin/README.md)
serves, for a world or for one player, while your plugin runs. Requests travel as Pumpkin plugin
messages, so plugins in any language can use the [message format](#message-format) below; the
package provides the format, a client and a keeper for TypeScript plugins.

Read [World and player LOD policies](../../../../packages/distant-horizons-support-pumpkin/docs/world-policies.md)
first: it explains how policies combine and what the Distant Horizons client sees.

## Keep a policy in force

A policy expires unless your plugin renews it, so a plugin that crashes or is removed leaves
nothing behind. `PolicyKeeper` does the renewing. It also sends your policies again when Distant
Horizons Support loads after your plugin or restarts:

```ts
import { DistantHorizonsSupportClient, PolicyKeeper } from '@pumpkin-plugins/distant-horizons-support-api';
import { ipcSend } from '@pumpkin-plugins/plugin-kit/ipc';
import { monotonicMs } from '@pumpkin-plugins/plugin-kit/wasi-clock';

const keeper = new PolicyKeeper(new DistantHorizonsSupportClient(ipcSend), monotonicMs, (state) => {
    if (state.kind !== 'active') console.warn(`LOD policy not in force: ${state.reason}`);
});

// No LODs in the world that holds the pocket interiors, while this plugin runs.
keeper.setWorld({ world: 'pockets' }, { enabled: false });
// Call keeper.tick() from a repeating task, and keeper.stop() when the plugin unloads.
```

`stop()` clears every policy your plugin set. A keeper renews after a third of the policy lifetime,
60 seconds by default, and retries every five seconds while Distant Horizons Support can't be
reached. Its state is `unavailable` when the plugin isn't installed or is an older release without
this API, and `rejected` when the operator refused your plugin (`not_allowed`) or turned the API off
(`api_disabled`).

Use the client directly for one-off calls:

```ts
import { DistantHorizonsSupportClient, UnavailableError } from '@pumpkin-plugins/distant-horizons-support-api';
import { ipcSend } from '@pumpkin-plugins/plugin-kit/ipc';

const dh = new DistantHorizonsSupportClient(ipcSend);
try {
    const info = dh.hello();
    // Cap one player during a cutscene; clear it when the cutscene ends.
    if (info.api.allowed) dh.setPlayerPolicy('Alice', { render_distance: 0 }, 30);
    const player = dh.getPlayer('Alice'); // player.dh.detected: whether Alice has the mod.
} catch (err) {
    if (!(err instanceof UnavailableError)) throw err;
    // Distant Horizons Support isn't installed.
}
```

## Examples

| Goal | Policy |
| --- | --- |
| Lobby without LODs | `setWorld({ world: 'lobby' }, { enabled: false })` |
| Arena worlds with a small radius | `setWorld({ world: 'arena_*' }, { render_distance: 16, generation: false })` |
| One player capped, in every world | `setPlayer('Alice', { render_distance: 8 })` |
| Pocket interiors in one shared world | `setWorld({ world: 'pockets' }, { enabled: false })` |

Policies can only make LODs stricter than the server's config, and the most restrictive policy
wins when plugins disagree. Setting `enabled: true` or a larger radius therefore never turns LODs on
or raises a limit.

## Message format

Send UTF-8 JSON to the plugin named `DistantHorizonsSupportPumpkin` with Pumpkin's
`send-ipc-message`. Every message is an object with the format version `v` (currently `1`) and an
operation `op`; the reply is an object with `v`, `ok` and the fields below. A message may be at most
16,384 bytes. Distant Horizons Support keeps each plugin's policies apart under the sender name
Pumpkin reports, so a plugin can only see, renew or clear its own policies.

```json
{"v":1,"op":"set_world_policy","world":"pockets","policy":{"enabled":false},"ttl_seconds":60}
{"v":1,"ok":true,"expires_in_seconds":60}
```

| `op` | Request fields | Reply fields |
| --- | --- | --- |
| `hello` | none; answered whatever `v` is | `plugin`, `version`, `protocols` (supported `v` values), `dh` (`protocol`, `version`), `api` (`enabled`, `allowed`, `max_entries`, `ttl_seconds` with `min`, `max`, `default`) |
| `set_world_policy` | `world`, `dimension` (patterns, both optional), `policy`, optional `ttl_seconds` | `expires_in_seconds` |
| `clear_world_policy` | `world`, `dimension` exactly as set | `removed` (boolean) |
| `set_player_policy` | `player`, `policy`, optional `ttl_seconds` | `expires_in_seconds` |
| `clear_player_policy` | `player` | `removed` (boolean) |
| `clear_all` | none | `removed` (count) |
| `renew` | none; restarts the lifetime of every policy of the sender | `renewed` (count) |
| `list` | none | `worlds` and `players`: the sender's policies with `expires_in_seconds` |
| `get_policy` | `world`, `dimension`, optional `player` | `policy`, `sources`, `serving` |
| `get_player` | `player` | `player`, `dh` (`detected`, `protocol`, `session`), `world`, `dimension`, `resolved` (`policy`, `sources`, `serving`, or null) |

- **`policy`** has the optional settings `enabled` (boolean), `render_distance` (whole chunks, 0 to
  4096, 0 for no LODs), `generation` and `sync` (booleans), as in `[world_policies]`. Unknown
  settings are refused.
- **Patterns** match the whole name, case-sensitively: `*` is any run of characters and `?` one
  character. `world` is a world name of letters, digits, `_ - : @ .` (at most 150 characters) and
  defaults to `*`. `dimension` is a lowercase dimension such as `minecraft:the_nether` and also
  defaults to `*`. The world name is the client's LOD level key. Custom worlds can report the same
  dimension as the overworld, so match them by `world`. The selector `{world, dimension}` identifies
  a policy: setting the same selector again replaces it.
- **`player`** is the player's current name, 1 to 64 characters without control characters.
- **`ttl_seconds`** is 5 to 3600 and defaults to 60.
- **`sources`** names, for each setting, the layer that decided it: `global`, `config`, `world`
  (a world policy from a plugin) or `player`. **`serving`** is false when the policy leaves the
  client nothing to request.
- **`get_player`** reports `detected` once the player's client has sent a Distant Horizons
  message since joining, with the network `protocol` it spoke, and `session` while it is being
  served. Without a session, `world`, `dimension` and `resolved` are null.

A refusal looks like `{"v":1,"ok":false,"error":{"code":"not_allowed","message":"…"}}`. Codes are
stable; treat a code you don't know like `invalid_argument`.

| Code | Meaning |
| --- | --- |
| `invalid_message` | Not a JSON object, or larger than 16,384 bytes. |
| `unsupported_version` | Another `v`; `supported` lists the versions this plugin speaks. |
| `unknown_op` | The operation doesn't exist in this version. |
| `invalid_argument` | A field is missing or out of range; the message names it. |
| `api_disabled` | The operator set `api.enabled = false`. Only `hello` is answered. |
| `not_allowed` | The sender isn't in `api.allowed`. Only `hello` is answered. |
| `limit_reached` | The sender already has `api.max_entries_per_plugin` policies. |

Before this API existed, Distant Horizons Support answered every plugin other than PumpkinPIE with
`{"ok":false,"error":"Expansion callback refused"}`, without `v`. A reply without `v` therefore means
the installed release is too old for policies. Pumpkin's own error, when the plugin isn't loaded,
comes back as the error of `send-ipc-message`.

The messages a plugin sends to keep a world without LODs while it runs, then restore it:

```json
{"v":1,"op":"hello"}
{"v":1,"op":"set_world_policy","world":"pockets","policy":{"render_distance":0},"ttl_seconds":60}
{"v":1,"op":"renew"}
{"v":1,"op":"clear_world_policy","world":"pockets"}
```

Send `renew` well within the lifetime, for example every 20 seconds. If it reports fewer policies
than you set, Distant Horizons Support restarted: send them again.

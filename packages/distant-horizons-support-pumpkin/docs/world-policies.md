# World and player LOD policies

A LOD policy decides how much Distant Horizons terrain the plugin serves to a player. By default
every world gets the global settings in `[support]`, exactly as before. You can give some worlds a
smaller request radius or turn LODs off there, and other plugins can tighten the policy while the
server runs, for one world or for one player.

Typical uses:

- A lobby or hub world where LODs are pointless: turn them off.
- A minigame arena: cap the request radius to the arena.
- A world whose distant terrain must stay hidden, such as pocket interiors that sit a few hundred
  blocks apart in one shared world: turn LODs off there from the config, or from the plugin that
  owns the world.
- A player in a cutscene, spectating someone else or in a staff mode: another plugin turns LODs off
  or caps them for that player only, wherever they are.

## Configure a world

Add an entry under `[world_policies]` in `plugins/data/DistantHorizonsSupportPumpkin/config.toml`
and restart the server:

```toml
# No LODs in the lobby.
[world_policies.lobby]
enabled = false

# Arenas: request at most 16 chunks around the player and don't ask for missing terrain.
[world_policies.arenas]
world = "arena_*"
render_distance = 16
generation = false

# The Nether of the default world, wherever its name is "world".
[world_policies.nether]
world = "world"
dimension = "minecraft:the_nether"
render_distance = 64
```

| Setting | Meaning |
| --- | --- |
| `world` | World name pattern. Defaults to the entry's own name, so `[world_policies.lobby]` matches the world named `lobby`. |
| `dimension` | Dimension pattern such as `minecraft:the_nether`. Defaults to every dimension. |
| `enabled` | `false` stops all LOD service in matching worlds. |
| `render_distance` | Request radius in chunks, from 0 to 4096. It replaces `support.render_distance` in matching worlds, so it can be larger or smaller. `0` means no LODs. |
| `generation` | `false` stops requests for terrain the client hasn't received before. Cached sections can still be updated when `sync` allows it. |
| `sync` | `false` stops requests that refresh LODs the client already has. |

Leave a setting out to keep the global value. Patterns are case-sensitive and match the whole
name: `*` matches any run of characters and `?` matches one character.

### World names and dimensions on Pumpkin

The plugin uses Pumpkin's world name as the Distant Horizons level key, so the client keeps a
separate LOD store for each world name. A world created by a plugin has its own name, but Pumpkin
can report the same dimension for it as for the overworld: a custom world often reports
`minecraft:overworld`. Match custom worlds by `world`, not by `dimension`.

The three default dimensions of the main world share the name of its folder, usually `world`. Use
`dimension` to tell them apart, as in the Nether example above.

### When several entries match

All matching entries apply together. For each setting, the most restrictive value among the entries
that set it wins: the smallest `render_distance`, and `false` over `true`. The result replaces the
global value for that setting. The order of entries in the file never matters.

### Why the global minimum stays at 4

`support.render_distance` still accepts 4 to 4096. Four chunks are one LOD section, the smallest
unit the plugin captures and sends, so a smaller global value would leave a server that answers
almost nothing in every world. A per-world `render_distance` is an explicit choice for that world,
so it may be anything from 0, where 0 turns LODs off. A value from 1 to 3 still lets the client
ask for the sections around its own position.

## Policies from other plugins

Other plugins can change policies at runtime through Pumpkin plugin messages. The
[Distant Horizons Support API](../../../tools/apis/distant-horizons-support-api/docs/index.md)
describes the messages and a TypeScript client. Requests are accepted from the plugins listed in
`api.allowed`; the default `["*"]` accepts every plugin. Set `api.enabled = false` to turn the API
off.

A plugin's request can only make a policy stricter than the config. It can turn LODs off, lower the
radius or turn generation or sync off, but it can't turn on what your config turned off or raise a
radius. A plugin therefore can't make the server do more work than you configured, which is why the
API is open to every plugin by default.

Each request expires unless its plugin renews it, by default after 60 seconds, so a plugin that
crashes or is removed leaves nothing behind. Requests also end when the server restarts.

## How the policy is decided

For a player in a world, the plugin starts from the global settings, applies the matching
`[world_policies]` entries, then the matching world policies from plugins, then the plugins'
policies for that player:

1. **Global**: `support.render_distance`, with generation and sync on.
2. **Config world policy**: replaces each setting it sets, most restrictive entry first.
3. **Runtime world policy** from plugins: can only make each setting stricter.
4. **Player policy** from plugins: can only make each setting stricter, in every world.

Several plugins with requests for the same world or player combine the same way: the most
restrictive value wins. The result doesn't depend on which plugin asked first, and when one plugin's
request expires or is cleared, the others still apply.

The client's own Distant Horizons settings come last: it never gets more than it asked for.

## What the client sees

The plugin only sends messages to players whose Distant Horizons mod has contacted it; other
players get nothing. When a player's policy changes, the plugin sends a new session configuration
within one server tick:

| Situation | Messages | Client behavior |
| --- | --- | --- |
| Joins or reconnects into any world | Level init with the world name, then the session configuration for that world | Loads the LOD store for that world and requests at most what the policy allows |
| Moves to another world, or respawns in one | Rejections for its open requests in the old world, then level init and configuration for the new world | Switches to the new world's LOD store and applies its policy at once |
| Enters a world with LODs off | Level init, then a configuration with generation off, sync off and both distances 0 | Stops requesting LODs; the server also rejects any request for that world |
| Its policy changes in the same world | The new configuration, and rejections for open requests the new policy no longer allows; turning LODs off also rejects queued responses | Applies the new limits at once |
| Returns to a world with LODs on | Level init and that world's configuration | Requests LODs again within the restored limits |

In a world with LODs off, the plugin doesn't capture or cache terrain for that player and drops
their background refreshes. Operators can still capture terrain there with `/dhs generate`.

## Limits of server-side control

The server controls what it sends, not what the client draws:

- The client still shows LODs it already stored for that world name from an earlier visit, and LODs
  it builds itself from the chunks the server sends during normal play. To keep a world's terrain
  hidden from the start, turn its LODs off before players visit it.
- The client's own render distance setting decides how far it draws.
- The server can't keep a client from using a smaller radius than the policy; it only caps it.

## Design notes

These notes record what the protocol allows and why the plugin behaves as described. They refer to
[Distant Horizons core 3.3.4](https://gitlab.com/distant-horizons-team/distant-horizons-core/-/tree/3.3.4),
which speaks protocol 16.

**Turning LODs off.** The session configuration (message 4) has no "disabled" flag, but three of
its fields together express it. A generator plan of `DISABLED` (value 3 in `EDhApiGeneratorPlan`)
stops generation requests: `DhClientLevel.shouldDoWorldGen` requires
`getGeneratorPlan().generationEnabled`. Sync-on-load off stops update requests:
`SyncOnLoadRequestQueue` returns early when `getSynchronizeOnLoad()` is false. A distance of 0 on its
own is not enough, because the client compares the signed Chebyshev distance from the player to a
section with `distance * 16` (`RemoteWorldRetrievalQueue`, `SyncOnLoadRequestQueue`), and the
sections around the player have a distance of 0 or less. The plugin therefore sends plan 3, sync off
and both distances 0 for a world with LODs off, and also rejects requests for that world itself.

**Applying a policy at once.** The client replaces its session configuration whenever the server
sends message 4, not only in reply to its own configuration (`ClientNetworkState`'s
`SessionConfigMessage` handler). The plugin can therefore push a new policy at any time.

**No close message on a world change.** A close message (message 1) closes the client's network
session for the rest of the connection: `NetworkSession` closes itself on `CloseReasonMessage` and
ignores every later message, and `ClientPluginChannelApi` turns off server-provided level keys. The
plugin used to send one on every world change. It now rejects the player's open requests and sends
the new level and configuration instead, as the Distant Horizons server does: it answers each level
request with `LevelInitMessage` and keeps the session open. Responses for requests the client has
already cancelled are ignored by the client.

**Announcing worlds with LODs off.** A custom world can report the same dimension as the overworld,
and the client may then keep its Minecraft level object when the player changes worlds. If the
plugin stayed silent, the client would keep drawing the previous world's LODs. Sending the level
init with the new world name makes it switch to that world's own, usually empty, store.

**Real-time updates and bandwidth.** The plugin never offers real-time updates, so a policy has no
setting for them. Request rates and bandwidth stay global settings.

The [DH Support](https://gitlab.com/distant-horizons-team/distant-horizons-server-plugin) plugin for
Paper offers per-world overrides of any setting and a per-world permission. This plugin keeps the
config to the settings that change what a player receives and adds patterns, dimension matching and
the runtime API.

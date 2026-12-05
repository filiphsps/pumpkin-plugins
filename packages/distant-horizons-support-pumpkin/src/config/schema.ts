import {
    bool,
    type ConfigValues,
    defineConfig,
    describeConfig,
    type Field,
    field,
    int,
    section,
    str,
    table,
} from '@pumpkin-plugins/config';
import { PLUGIN_NAME } from '../name.ts';
import { dimensionPattern, pluginNames, worldPattern } from './fields.ts';

/** Settings for bounded LOD requests and the identity announced to DH clients. */
export const schema = defineConfig(PLUGIN_NAME, {
    support: section({
        description: 'Distant Horizons Support limits.',
        fields: {
            server_key: str({
                description: 'Optional globally unique server key. Empty uses the client connection address.',
                default: '',
                check: {
                    test: (value) => value === '' || /^[a-zA-Z0-9_-]{1,128}$/.test(value),
                    expected: 'Use at most 128 letters, digits, underscores or hyphens.',
                },
            }),
            render_distance: int({
                description: 'Maximum LOD request radius in chunks, limited by the world border.',
                default: 128,
                min: 4,
                max: 4096,
            }),
            generation_requests_per_second: int({
                description:
                    'Maximum terrain generation requests per second advertised to each DH client. DH uses this for pacing and concurrency; pending_requests also caps it.',
                default: 20,
                min: 1,
                max: 128,
            }),
            sync_requests_per_second: int({
                description:
                    'Maximum cached LOD synchronization requests per second advertised to each DH client. DH uses this for pacing and concurrency; pending_requests also caps it.',
                default: 50,
                min: 1,
                max: 256,
            }),
            requests_per_player: int({
                description:
                    'Maximum active terrain captures per player. Misses waiting for a slot and cached responses bypass this limit.',
                default: 2,
                min: 1,
                max: 16,
            }),
            pending_requests: int({
                description: 'Maximum in-flight DH requests and queued responses across all players.',
                default: 16,
                min: 1,
                max: 1024,
            }),
            blocks_per_tick: int({
                description:
                    'Maximum block samples per server tick across all LOD requests. Actual work adapts to server MSPT.',
                default: 8192,
                min: 64,
                max: 196_608,
            }),
            packets_per_tick: int({
                description: 'Maximum transfer packets for newly captured LODs per server tick across all players.',
                default: 2,
                min: 1,
                max: 1024,
            }),
            cached_requests_per_tick: int({
                description:
                    'Maximum LOD cache lookups per server tick across all players. The same number separately limits terrain availability checks for requests the cache cannot answer.',
                default: 8,
                min: 1,
                max: 2048,
            }),
            cached_packets_per_tick: int({
                description: 'Maximum transfer packets for cached LODs per server tick across all players.',
                default: 64,
                min: 1,
                max: 16_384,
            }),
            memory_cache_entries: cacheLimit(
                'Maximum LOD sections cached in memory. Set to 0 to disable; any negative value means unlimited.',
                512,
            ),
            memory_cache_mb: int({
                description:
                    'Maximum megabytes of LOD data cached in memory; memory_cache_entries also applies. A complex section can take about 1 MB.',
                default: 64,
                min: 1,
                max: 2048,
            }),
            disk_cache_entries: cacheLimit(
                'Maximum LOD sections cached on disk. Set to 0 to disable; any negative value means unlimited.',
                4096,
            ),
            refresh_seconds: int({
                description: 'Rebuild cached sections after this age when all their chunks are loaded.',
                default: 30,
                min: 1,
                max: 3600,
            }),
        },
    }),
    worlds: table({
        description:
            'Per-world terrain capture settings. Vanilla dimensions use their standard heights; unknown dimensions require a height override.',
        entryName: 'world',
        exampleKey: 'world',
        fields: {
            height: int({
                description: 'World height in blocks above its minimum Y.',
                example: 384,
                min: 1,
                max: 4095,
            }),
            sample_biomes_3d: bool({
                description:
                    'Sample the biome at every captured height instead of using the surface biome for the whole column. Adds one world lookup per sampled block.',
                default: false,
            }),
        },
    }),
    world_policies: table({
        description:
            'LOD policies for matching worlds. An entry matches worlds whose name matches `world` (default: the entry name) and whose dimension matches `dimension` (default: any). Patterns are case-sensitive; `*` matches any run of characters and `?` one character. Settings left out keep the [support] value; when several entries match, the most restrictive value of each setting wins.',
        entryName: 'policy',
        exampleKey: 'lobby',
        fields: {
            world: worldPattern('World name pattern. Defaults to the entry name.', 'lobby'),
            dimension: dimensionPattern('Dimension pattern. Defaults to every dimension.', 'minecraft:overworld'),
            enabled: bool({ description: 'Serve LODs in matching worlds.', example: false }),
            render_distance: int({
                description:
                    'Request radius in chunks for matching worlds, replacing support.render_distance. 0 means no LODs.',
                example: 16,
                min: 0,
                max: 4096,
            }),
            generation: bool({
                description: "Accept requests for terrain the client hasn't received before.",
                example: true,
            }),
            sync: bool({ description: 'Accept requests that refresh LODs the client already has.', example: true }),
        },
    }),
    api: section({
        description: 'World and player LOD policies requested by other plugins. They can only restrict LODs.',
        fields: {
            enabled: bool({ description: 'Accept policy requests from other plugins.', default: true }),
            allowed: pluginNames({
                description: 'Plugins that may set and read policies. "*" allows every plugin.',
                default: ['*'],
            }),
            max_entries_per_plugin: int({
                description: 'How many world and player policies each plugin may keep at once.',
                default: 256,
                min: 1,
                max: 4096,
            }),
        },
    }),
});
type Values = ConfigValues<typeof schema>;
/** Typed plugin settings. */
export type Settings = Values['support'] & {
    worlds: Values['worlds'];
    world_policies: Values['world_policies'];
    api: Values['api'];
};
/** README and default-file options, shared by the config loader. */
export const renderOptions = { note: 'Changes apply after a server restart. Invalid files are left untouched.' };
/** Generated documentation for the installed settings file. */
export const configInfo = describeConfig(schema, 'config.toml', renderOptions);

function cacheLimit(description: string, defaultValue: number) {
    const integer = int({ description, default: defaultValue });
    return field<number>({
        type: 'integer',
        description,
        default: defaultValue,
        expected: 'a whole number',
        example: defaultValue,
        migrateFrom: ['support', 'cache_entries'],
        parse: (raw) => (typeof raw === 'bigint' && raw < 0n ? { ok: true, value: -1 } : integer.parse(raw)),
        format: String,
    }) as Field<number>;
}

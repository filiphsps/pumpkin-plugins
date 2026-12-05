import { strFromU8, strToU8 } from 'fflate';

/** The name Distant Horizons Support registers with Pumpkin, which is what other plugins send their messages to. */
export const DH_SUPPORT_PLUGIN = 'DistantHorizonsSupportPumpkin';

/**
 * Version of the message format. Every message carries it as `v`. A `hello` is answered whatever its
 * version, so a plugin can find out which versions the installed plugin speaks.
 */
export const PROTOCOL_VERSION = 1;

/** Bounds every request must stay within. */
export const LIMITS = {
    /** Largest accepted message, in UTF-8 bytes. */
    messageBytes: 16_384,
    /** Longest world name pattern, in characters. */
    world: 150,
    /** Longest dimension pattern, in characters. */
    dimension: 150,
    /** Longest player name, in characters. */
    player: 64,
    /** Largest `render_distance`, in chunks. */
    renderDistance: 4096,
    /** How long a policy lives without being renewed, in seconds. */
    ttlSeconds: { min: 5, max: 3600, default: 60 },
} as const;

/**
 * Policy settings, each optional. A setting left out keeps the value from the lower layers.
 *
 * The names match the `[world_policies]` settings in the plugin's config file.
 */
export interface LodPolicy {
    /** `false` stops all LOD service. */
    enabled?: boolean;
    /** `false` stops requests for terrain the client hasn't received before. */
    generation?: boolean;
    /** Request radius in chunks; 0 means no LODs. */
    render_distance?: number;
    /** `false` stops requests that refresh LODs the client already has. */
    sync?: boolean;
}

/** A fully resolved policy with every setting decided. */
export interface EffectiveLodPolicy {
    enabled: boolean;
    generation: boolean;
    render_distance: number;
    sync: boolean;
}

/**
 * The layer that decided a setting: the `[support]` defaults, a `[world_policies]` entry, a world
 * policy from a plugin, or a player policy from a plugin.
 */
export type PolicySource = 'global' | 'config' | 'world' | 'player';

/** A resolved policy, where each setting came from, and whether any LODs are served under it. */
export interface ResolvedPolicy {
    policy: EffectiveLodPolicy;
    /** True when the policy lets the client request at least some LODs. */
    serving: boolean;
    sources: Record<keyof EffectiveLodPolicy, PolicySource>;
}

/**
 * Which worlds a world policy applies to. Both are patterns where `*` matches any run of characters
 * and `?` one character; an omitted pattern matches everything.
 */
export interface WorldSelector {
    /** Dimension pattern, such as `minecraft:the_nether`. */
    dimension?: string;
    /** World name pattern, such as `arena_*`. The world name is also the client's LOD level key. */
    world?: string;
}

/** A world policy as `list` reports it. */
export interface WorldPolicyEntry {
    dimension: string;
    /** Seconds until the policy expires unless it is renewed. */
    expires_in_seconds: number;
    policy: LodPolicy;
    world: string;
}

/** A player policy as `list` reports it. */
export interface PlayerPolicyEntry {
    /** Seconds until the policy expires unless it is renewed. */
    expires_in_seconds: number;
    player: string;
    policy: LodPolicy;
}

/** What the plugin knows about one player's Distant Horizons client. */
export interface PlayerInfo {
    dh: {
        /** The player's client has sent a Distant Horizons message since the player joined. */
        detected: boolean;
        /** The Distant Horizons network protocol the client speaks, when it has sent a message. */
        protocol: number | null;
        /** The client has an open session: it speaks the supported protocol and is served LODs. */
        session: boolean;
    };
    /** Dimension of the player's session, or null without one. */
    dimension: string | null;
    player: string;
    /** The policy that applies to the player in their session world, or null without a session. */
    resolved: ResolvedPolicy | null;
    /** World name of the player's session, or null without one. */
    world: string | null;
}

/** What the plugin offers, as `hello` reports it. */
export interface HelloInfo {
    api: {
        /** Whether the sender may use the other operations. */
        allowed: boolean;
        /** Whether the operator turned the API on. */
        enabled: boolean;
        /** How many world and player policies one plugin may keep at once. */
        max_entries: number;
        ttl_seconds: { default: number; max: number; min: number };
    };
    /** The Distant Horizons client release and network protocol the plugin serves. */
    dh: { protocol: number; version: string };
    plugin: string;
    /** Message format versions the plugin understands. */
    protocols: number[];
    version: string;
}

/** A message to Distant Horizons Support. */
export type Request =
    | { op: 'hello' }
    | ({ op: 'set_world_policy'; policy: LodPolicy; ttl_seconds?: number } & WorldSelector)
    | ({ op: 'clear_world_policy' } & WorldSelector)
    | { op: 'set_player_policy'; player: string; policy: LodPolicy; ttl_seconds?: number }
    | { op: 'clear_player_policy'; player: string }
    | { op: 'clear_all' }
    | { op: 'renew' }
    | { op: 'list' }
    | { op: 'get_policy'; world: string; dimension: string; player?: string }
    | { op: 'get_player'; player: string };

/** The operations of this message format version. */
export const OPERATIONS = [
    'hello',
    'set_world_policy',
    'clear_world_policy',
    'set_player_policy',
    'clear_player_policy',
    'clear_all',
    'renew',
    'list',
    'get_policy',
    'get_player',
] as const satisfies readonly Request['op'][];

/** Stable error codes. New codes may be added; treat an unknown code like `invalid_argument`. */
export type ErrorCode =
    | 'invalid_message'
    | 'unsupported_version'
    | 'unknown_op'
    | 'invalid_argument'
    | 'api_disabled'
    | 'not_allowed'
    | 'limit_reached';

/** A refusal, with a code to branch on and a message for people. */
export interface ApiError {
    code: ErrorCode;
    message: string;
}

/** The successful answer to each operation. */
export interface Replies {
    clear_all: { removed: number };
    clear_player_policy: { removed: boolean };
    clear_world_policy: { removed: boolean };
    get_player: PlayerInfo;
    get_policy: ResolvedPolicy;
    hello: HelloInfo;
    list: { players: PlayerPolicyEntry[]; worlds: WorldPolicyEntry[] };
    renew: { renewed: number };
    set_player_policy: { expires_in_seconds: number };
    set_world_policy: { expires_in_seconds: number };
}

/** An answer from Distant Horizons Support. */
export type Reply<Op extends Request['op'] = Request['op']> =
    | ({ ok: true } & Replies[Op])
    | { ok: false; error: ApiError; supported?: number[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
// C0 and C1 controls and the Unicode line breaks would forge server log lines.
const hasControl = (value: string) =>
    [...value].some((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
    });

/** Whether a string is a world name pattern: letters, digits, `_`, `-`, `:`, `@`, `.`, `*` and `?`. */
export function isWorldPattern(value: unknown): value is string {
    return typeof value === 'string' && value.length <= LIMITS.world && /^[A-Za-z0-9_\-:@.*?]+$/.test(value);
}

/** Whether a string is a dimension pattern such as `minecraft:the_nether` or `minecraft:*`. */
export function isDimensionPattern(value: unknown): value is string {
    return typeof value === 'string' && value.length <= LIMITS.dimension && /^[a-z0-9_\-:./*?]+$/.test(value);
}

/** Whether a string can be a player name: not empty, short and without control characters. */
export function isPlayerName(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= LIMITS.player && !hasControl(value);
}

/**
 * Whether a pattern matches a whole name. `*` matches any run of characters, `?` exactly one, and
 * every other character only itself, case-sensitively.
 */
export function globMatches(pattern: string, value: string): boolean {
    // Iterative wildcard matching with backtracking to the last `*`; linear in practice, no regex.
    let p = 0,
        v = 0,
        star = -1,
        resume = 0;
    while (v < value.length) {
        if (p < pattern.length && (pattern[p] === '?' || pattern[p] === value[v])) {
            p++;
            v++;
        } else if (p < pattern.length && pattern[p] === '*') {
            star = p++;
            resume = v;
        } else if (star >= 0) {
            p = star + 1;
            v = ++resume;
        } else return false;
    }
    while (pattern[p] === '*') p++;
    return p === pattern.length;
}

const POLICY_KEYS = ['enabled', 'render_distance', 'generation', 'sync'] as const;

/**
 * Reads a policy from another plugin's message.
 * @returns The policy, or an error text naming the first bad setting.
 */
export function readPolicy(value: unknown): { policy: LodPolicy } | { error: string } {
    if (!isRecord(value)) return { error: 'policy must be an object' };
    const unknown = Object.keys(value).find((key) => !(POLICY_KEYS as readonly string[]).includes(key));
    if (unknown !== undefined) return { error: `policy has an unknown setting ${JSON.stringify(unknown)}` };
    const policy: LodPolicy = {};
    for (const key of ['enabled', 'generation', 'sync'] as const) {
        const setting = value[key];
        if (setting === undefined) continue;
        if (typeof setting !== 'boolean') return { error: `policy.${key} must be true or false` };
        policy[key] = setting;
    }
    const distance = value.render_distance;
    if (distance !== undefined) {
        if (
            typeof distance !== 'number' ||
            !Number.isInteger(distance) ||
            distance < 0 ||
            distance > LIMITS.renderDistance
        )
            return { error: `policy.render_distance must be a whole number from 0 to ${LIMITS.renderDistance}` };
        policy.render_distance = distance;
    }
    return { policy };
}

/** Writes a request as the bytes of an IPC message. */
export function encodeRequest(request: Request): Uint8Array {
    return strToU8(JSON.stringify({ v: PROTOCOL_VERSION, ...request }));
}

/** Writes a reply as the bytes of an IPC message. */
export function encodeReply(reply: Reply): Uint8Array {
    return strToU8(JSON.stringify({ v: PROTOCOL_VERSION, ...reply }));
}

/** Builds a refusal reply. */
export function failure(code: ErrorCode, message: string): Reply {
    return { ok: false, error: { code, message } };
}

type Decoded = { request: Request } | { error: ApiError; supported?: number[] };

const invalid = (message: string): Decoded => ({ error: { code: 'invalid_argument', message } });

function readSelector(value: Record<string, unknown>): WorldSelector | string {
    if (value.world !== undefined && !isWorldPattern(value.world))
        return `world must be a world name pattern of at most ${LIMITS.world} letters, digits, _ - : @ . * ?`;
    if (value.dimension !== undefined && !isDimensionPattern(value.dimension))
        return `dimension must be a dimension pattern of at most ${LIMITS.dimension} lowercase letters, digits, _ - : . / * ?`;
    return {
        ...(value.world === undefined ? {} : { world: value.world as string }),
        ...(value.dimension === undefined ? {} : { dimension: value.dimension as string }),
    };
}

function readTtl(value: unknown): number | undefined | string {
    if (value === undefined) return undefined;
    const { min, max } = LIMITS.ttlSeconds;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
        return `ttl_seconds must be a whole number from ${min} to ${max}`;
    return value;
}

/**
 * Reads a request, checking every field because it comes from another plugin.
 * @returns The request, or the error to send back.
 */
export function decodeRequest(bytes: Uint8Array): Decoded {
    if (bytes.length > LIMITS.messageBytes)
        return {
            error: { code: 'invalid_message', message: `the message is larger than ${LIMITS.messageBytes} bytes` },
        };
    let value: unknown;
    try {
        value = JSON.parse(strFromU8(bytes));
    } catch {
        return { error: { code: 'invalid_message', message: 'the message is not JSON' } };
    }
    if (!isRecord(value)) return { error: { code: 'invalid_message', message: 'the message is not a JSON object' } };
    if (value.op === 'hello') return { request: { op: 'hello' } };
    if (value.v !== PROTOCOL_VERSION)
        return {
            error: {
                code: 'unsupported_version',
                message: `unsupported message version ${JSON.stringify(value.v ?? null)}; this plugin speaks ${PROTOCOL_VERSION}`,
            },
            supported: [PROTOCOL_VERSION],
        };

    switch (value.op) {
        case 'clear_all':
        case 'renew':
        case 'list':
            return { request: { op: value.op } };
        case 'set_world_policy':
        case 'clear_world_policy': {
            const selector = readSelector(value);
            if (typeof selector === 'string') return invalid(selector);
            if (value.op === 'clear_world_policy') return { request: { op: value.op, ...selector } };
            const read = readPolicy(value.policy);
            if ('error' in read) return invalid(read.error);
            const ttl = readTtl(value.ttl_seconds);
            if (typeof ttl === 'string') return invalid(ttl);
            return {
                request: {
                    op: value.op,
                    ...selector,
                    policy: read.policy,
                    ...(ttl === undefined ? {} : { ttl_seconds: ttl }),
                },
            };
        }
        case 'set_player_policy':
        case 'clear_player_policy':
        case 'get_player': {
            if (!isPlayerName(value.player))
                return invalid(`player must be a player name of 1 to ${LIMITS.player} characters`);
            if (value.op !== 'set_player_policy') return { request: { op: value.op, player: value.player } };
            const read = readPolicy(value.policy);
            if ('error' in read) return invalid(read.error);
            const ttl = readTtl(value.ttl_seconds);
            if (typeof ttl === 'string') return invalid(ttl);
            return {
                request: {
                    op: value.op,
                    player: value.player,
                    policy: read.policy,
                    ...(ttl === undefined ? {} : { ttl_seconds: ttl }),
                },
            };
        }
        case 'get_policy': {
            // A query names one concrete world, so `*` and `?` are plain characters here.
            if (!isWorldPattern(value.world)) return invalid('world must be a world name');
            if (!isDimensionPattern(value.dimension))
                return invalid('dimension must be a dimension such as minecraft:overworld');
            if (value.player !== undefined && !isPlayerName(value.player))
                return invalid(`player must be a player name of 1 to ${LIMITS.player} characters`);
            return {
                request: {
                    op: 'get_policy',
                    world: value.world,
                    dimension: value.dimension,
                    ...(value.player === undefined ? {} : { player: value.player as string }),
                },
            };
        }
        default:
            return { error: { code: 'unknown_op', message: `unknown operation ${JSON.stringify(value.op ?? null)}` } };
    }
}

/**
 * Reads a reply envelope. The fields of a successful reply are checked by the caller that knows
 * which operation it asked for.
 * @returns The reply, or undefined when the bytes aren't a reply this version understands.
 */
export function decodeReply(bytes: Uint8Array): Reply | undefined {
    try {
        const value: unknown = JSON.parse(strFromU8(bytes));
        if (!isRecord(value) || value.v !== PROTOCOL_VERSION || typeof value.ok !== 'boolean') return undefined;
        if (value.ok) {
            const { v: _version, ...reply } = value;
            return reply as Reply;
        }
        const error = isRecord(value.error) ? value.error : {};
        return {
            ok: false,
            error: {
                code: (typeof error.code === 'string' ? error.code : 'invalid_argument') as ErrorCode,
                message: typeof error.message === 'string' ? error.message : 'unknown error',
            },
            ...(Array.isArray(value.supported) ? { supported: value.supported.filter(Number.isInteger) } : {}),
        };
    } catch {
        return undefined;
    }
}

import {
    type EffectiveLodPolicy,
    globMatches,
    type LodPolicy,
    type PolicySource,
    type ResolvedPolicy,
} from '@pumpkin-plugins/distant-horizons-support-api';
import type { Settings } from '../config/schema.ts';

/** The world-matching settings of one `[world_policies]` entry or runtime world policy. */
export interface WorldMatch {
    dimension?: string;
    world?: string;
}

/** Policies from other plugins that may apply, already filtered to unexpired entries. */
export interface RuntimePolicies {
    /** Policies for one player, from every plugin that set one. */
    players(player: string): Iterable<LodPolicy>;
    /** World policies from every plugin, with their selectors. */
    worlds(): Iterable<{ dimension: string; policy: LodPolicy; world: string }>;
}

const KEYS = ['enabled', 'render_distance', 'generation', 'sync'] as const;

/** Whether a resolved policy lets the client request any LODs at all. */
export function isServing(policy: EffectiveLodPolicy): boolean {
    return policy.enabled && policy.render_distance > 0 && (policy.generation || policy.sync);
}

/** The value of a setting that restricts more: the smaller distance, or `false` over `true`. */
function stricter<K extends (typeof KEYS)[number]>(
    key: K,
    a: EffectiveLodPolicy[K],
    b: EffectiveLodPolicy[K],
): EffectiveLodPolicy[K] {
    if (key === 'render_distance') return Math.min(a as number, b as number) as EffectiveLodPolicy[K];
    return ((a as boolean) && (b as boolean)) as EffectiveLodPolicy[K];
}

/**
 * Resolves the policy for a world, and for a player in it when one is named.
 *
 * The `[support]` values are the base. Matching `[world_policies]` entries replace each setting they
 * set, the most restrictive entry winning. Runtime world policies, then the player's policies, can only
 * make a setting stricter.
 *
 * @param world - The world name, which is also the client's LOD level key.
 * @param dimension - The world's dimension, such as `minecraft:overworld`.
 */
export function resolvePolicy(
    settings: Pick<Settings, 'render_distance' | 'world_policies'>,
    runtime: RuntimePolicies,
    world: string,
    dimension: string,
    player?: string,
): ResolvedPolicy {
    const policy: EffectiveLodPolicy = {
        enabled: true,
        render_distance: settings.render_distance,
        generation: true,
        sync: true,
    };
    const sources: Record<keyof EffectiveLodPolicy, PolicySource> = {
        enabled: 'global',
        render_distance: 'global',
        generation: 'global',
        sync: 'global',
    };

    const configured: Partial<EffectiveLodPolicy> = {};
    for (const [name, entry] of Object.entries(settings.world_policies)) {
        if (!matches({ world: entry.world ?? name, dimension: entry.dimension }, world, dimension)) continue;
        for (const key of KEYS) {
            const value = entry[key];
            if (value === undefined) continue;
            const current = configured[key];
            (configured as Record<string, unknown>)[key] =
                current === undefined ? value : stricter(key, current, value);
        }
    }
    for (const key of KEYS) {
        const value = configured[key];
        if (value === undefined) continue;
        (policy as unknown as Record<string, unknown>)[key] = value;
        sources[key] = 'config';
    }

    const restrict = (layer: LodPolicy, source: PolicySource) => {
        for (const key of KEYS) {
            const value = layer[key];
            if (value === undefined) continue;
            const next = stricter(key, policy[key], value);
            if (next === policy[key]) continue;
            (policy as unknown as Record<string, unknown>)[key] = next;
            sources[key] = source;
        }
    };
    for (const entry of runtime.worlds()) {
        if (matches(entry, world, dimension)) restrict(entry.policy, 'world');
    }
    if (player !== undefined) for (const layer of runtime.players(player)) restrict(layer, 'player');

    return { policy, sources, serving: isServing(policy) };
}

/** Whether a world selector matches a world; an omitted pattern matches everything. */
export function matches(selector: WorldMatch, world: string, dimension: string): boolean {
    return (
        globMatches(selector.world ?? '*', world) &&
        (selector.dimension === undefined || globMatches(selector.dimension, dimension))
    );
}

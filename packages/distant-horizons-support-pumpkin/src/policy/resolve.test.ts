import type { LodPolicy } from '@pumpkin-plugins/distant-horizons-support-api';
import { describe, expect, it } from 'vitest';
import type { Settings } from '../config/schema.ts';
import { type RuntimePolicies, resolvePolicy } from './resolve.ts';

type WorldPolicies = Settings['world_policies'];

function runtime(
    worlds: { world: string; dimension: string; policy: LodPolicy }[] = [],
    players: Record<string, LodPolicy[]> = {},
): RuntimePolicies {
    return { worlds: () => worlds, players: (player) => players[player] ?? [] };
}

const resolve = (
    worldPolicies: WorldPolicies,
    world: string,
    dimension = 'minecraft:overworld',
    layers = runtime(),
    player?: string,
) => resolvePolicy({ render_distance: 128, world_policies: worldPolicies }, layers, world, dimension, player);

describe('resolvePolicy', () => {
    it('serves the global settings when nothing is configured', () => {
        expect(resolve({}, 'world')).toEqual({
            policy: { enabled: true, render_distance: 128, generation: true, sync: true },
            sources: { enabled: 'global', render_distance: 'global', generation: 'global', sync: 'global' },
            serving: true,
        });
    });

    it('matches an entry by its own name unless it sets a world pattern', () => {
        const policies: WorldPolicies = {
            lobby: { enabled: false },
            arenas: { world: 'arena_*', render_distance: 16 },
        };
        expect(resolve(policies, 'lobby')).toMatchObject({ serving: false, sources: { enabled: 'config' } });
        expect(resolve(policies, 'arena_7').policy.render_distance).toBe(16);
        expect(resolve(policies, 'arenas').policy.render_distance).toBe(128);
        expect(resolve(policies, 'world').serving).toBe(true);
    });

    it('tells the default dimensions apart by dimension pattern', () => {
        const policies = {
            nether: { world: 'world', dimension: 'minecraft:the_nether', render_distance: 32 },
        } as never;
        expect(resolve(policies, 'world', 'minecraft:the_nether').policy.render_distance).toBe(32);
        expect(resolve(policies, 'world', 'minecraft:overworld').policy.render_distance).toBe(128);
    });

    it('lets a config entry raise the global distance, and takes the most restrictive of overlapping entries', () => {
        expect(
            resolve({ main: { world: 'world', render_distance: 512 } } as never, 'world').policy.render_distance,
        ).toBe(512);
        const overlapping = {
            wide: { world: '*', render_distance: 512, sync: true },
            narrow: { world: 'world', render_distance: 64, sync: false },
        } as never;
        expect(resolve(overlapping, 'world').policy).toMatchObject({ render_distance: 64, sync: false });
        expect(resolve(overlapping, 'other').policy).toMatchObject({ render_distance: 512, sync: true });
    });

    it('treats a zero distance, or both request classes off, as no LODs', () => {
        expect(resolve({ w: { world: 'w', render_distance: 0 } } as never, 'w').serving).toBe(false);
        expect(resolve({ w: { world: 'w', generation: false, sync: false } } as never, 'w').serving).toBe(false);
        expect(resolve({ w: { world: 'w', generation: false } } as never, 'w').serving).toBe(true);
    });

    it('lets runtime world and player policies only restrict, most restrictive first', () => {
        const config = { lobby: { enabled: false }, small: { world: 'small', render_distance: 8 } } as never;
        const layers = runtime(
            [
                { world: 'lobby', dimension: '*', policy: { enabled: true, render_distance: 4096 } },
                { world: 'small', dimension: '*', policy: { render_distance: 64 } },
                { world: 'arena_*', dimension: '*', policy: { render_distance: 32 } },
                { world: '*', dimension: '*', policy: { render_distance: 48, generation: false } },
            ],
            { Alice: [{ render_distance: 16 }, { sync: false }], Bob: [{ render_distance: 4096 }] },
        );
        expect(resolve(config, 'lobby', undefined, layers).serving).toBe(false);
        expect(resolve(config, 'small', undefined, layers).policy.render_distance).toBe(8);
        expect(resolve(config, 'arena_1', undefined, layers)).toMatchObject({
            policy: { render_distance: 32, generation: false },
            sources: { render_distance: 'world', generation: 'world' },
        });
        expect(resolve(config, 'arena_1', undefined, layers, 'Alice')).toMatchObject({
            policy: { render_distance: 16, generation: false, sync: false },
            sources: { render_distance: 'player', sync: 'player' },
            serving: false,
        });
        expect(resolve(config, 'arena_1', undefined, layers, 'Bob').policy.render_distance).toBe(32);
    });
});

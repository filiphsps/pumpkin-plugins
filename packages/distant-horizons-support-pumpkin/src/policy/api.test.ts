import { decodeReply, encodeRequest, type Request } from '@pumpkin-plugins/distant-horizons-support-api';
import { MemoryFiles, MemoryLogger } from '@pumpkin-plugins/plugin-kit/testing';
import { strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readSettings } from '../config/load.ts';
import { PolicyApi } from './api.ts';
import { LodPolicies } from './policies.ts';

function fixture(config = '') {
    const files = new MemoryFiles(),
        log = new MemoryLogger();
    if (config) files.put('config.toml', config);
    const settings = readSettings(files, log);
    let time = 1_000;
    const policies = new LodPolicies(settings, () => time);
    const api = new PolicyApi({
        settings,
        policies,
        log,
        version: '1.2.3',
        playerInfo: (player) => ({
            player,
            dh: { detected: player === 'Alice', protocol: player === 'Alice' ? 16 : null, session: player === 'Alice' },
            world: player === 'Alice' ? 'world' : null,
            dimension: player === 'Alice' ? 'minecraft:overworld' : null,
            resolved: player === 'Alice' ? policies.resolve('world', 'minecraft:overworld', player) : null,
        }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: replies are checked field by field.
    const send = (sender: string, request: Request | Record<string, unknown>): any =>
        decodeReply(api.handle(sender, encodeRequest(request as Request)));
    const resolve = (world = 'world', player?: string) => policies.resolve(world, 'minecraft:overworld', player);
    return {
        send,
        resolve,
        policies,
        log,
        api,
        advance: (ms: number) => {
            time += ms;
        },
    };
}

describe('LOD policy API', () => {
    it('answers hello with what it offers, even when the API is off or the sender is not allowed', () => {
        const f = fixture();
        expect(f.send('Arena', { op: 'hello' })).toEqual({
            ok: true,
            plugin: 'DistantHorizonsSupportPumpkin',
            version: '1.2.3',
            protocols: [1],
            dh: { protocol: 16, version: '3.3.4' },
            api: { enabled: true, allowed: true, max_entries: 256, ttl_seconds: { min: 5, max: 3600, default: 60 } },
        });
        const off = fixture('[api]\nenabled = false\n');
        expect(off.send('Arena', { op: 'hello' }).api).toMatchObject({ enabled: false, allowed: false });
        expect(off.send('Arena', { op: 'renew' }).error.code).toBe('api_disabled');
    });

    it('applies a world policy, reports it, clears it and resolves the world again', () => {
        const f = fixture();
        expect(f.send('Arena', { op: 'set_world_policy', world: 'arena_*', policy: { render_distance: 0 } })).toEqual({
            ok: true,
            expires_in_seconds: 60,
        });
        expect(f.resolve('arena_1').serving).toBe(false);
        expect(f.send('Arena', { op: 'get_policy', world: 'arena_1', dimension: 'minecraft:overworld' })).toMatchObject(
            {
                ok: true,
                serving: false,
                sources: { render_distance: 'world' },
            },
        );
        expect(f.send('Arena', { op: 'list' })).toEqual({
            ok: true,
            worlds: [{ world: 'arena_*', dimension: '*', policy: { render_distance: 0 }, expires_in_seconds: 60 }],
            players: [],
        });
        expect(f.send('Arena', { op: 'clear_world_policy', world: 'arena_*' })).toEqual({ ok: true, removed: true });
        expect(f.send('Arena', { op: 'clear_world_policy', world: 'arena_*' })).toEqual({ ok: true, removed: false });
        expect(f.resolve('arena_1').serving).toBe(true);
        expect(f.log.of('info').join('\n')).toContain('set its first LOD policy');
    });

    it('keeps each plugin to its own policies and combines them most restrictively', () => {
        const f = fixture();
        f.send('Arena', { op: 'set_player_policy', player: 'Alice', policy: { render_distance: 32 } });
        f.send('Cutscenes', { op: 'set_player_policy', player: 'Alice', policy: { render_distance: 8 } });
        expect(f.resolve('world', 'Alice').policy.render_distance).toBe(8);

        // Another plugin can't clear or list Cutscenes' policy.
        expect(f.send('Arena', { op: 'clear_all' })).toEqual({ ok: true, removed: 1 });
        expect(f.send('Arena', { op: 'list' }).players).toEqual([]);
        expect(f.resolve('world', 'Alice').policy.render_distance).toBe(8);
        expect(f.send('Cutscenes', { op: 'clear_player_policy', player: 'Alice' })).toEqual({
            ok: true,
            removed: true,
        });
        expect(f.resolve('world', 'Alice').policy.render_distance).toBe(128);
    });

    it('expires policies that are not renewed, so a stopped plugin leaves nothing behind', () => {
        const f = fixture();
        const revision = f.policies.revision;
        f.send('Arena', { op: 'set_world_policy', world: 'w', policy: { enabled: false }, ttl_seconds: 10 });
        f.send('Arena', { op: 'set_player_policy', player: 'Bob', policy: { enabled: false } });

        f.advance(9_000);
        expect(f.send('Arena', { op: 'renew' })).toEqual({ ok: true, renewed: 2 });
        f.advance(9_000);
        expect(f.resolve('w').serving).toBe(false);
        f.policies.tick();
        expect(f.send('Arena', { op: 'list' }).worlds).toHaveLength(1);

        f.advance(10_000);
        expect(f.resolve('w').serving).toBe(true);
        const beforeExpiry = f.policies.revision;
        f.policies.tick();
        expect(f.policies.revision).toBeGreaterThan(beforeExpiry);
        expect(f.policies.revision).toBeGreaterThan(revision);
        f.advance(60_000);
        expect(f.send('Arena', { op: 'renew' })).toEqual({ ok: true, renewed: 0 });
    });

    it('limits how many policies one plugin may keep, but lets it replace and clear them', () => {
        const f = fixture('[api]\nmax_entries_per_plugin = 2\n');
        f.send('Arena', { op: 'set_world_policy', world: 'a', policy: {} });
        f.send('Arena', { op: 'set_player_policy', player: 'Alice', policy: {} });
        expect(f.send('Arena', { op: 'set_world_policy', world: 'b', policy: {} }).error).toEqual({
            code: 'limit_reached',
            message: 'at most 2 policies can be set per plugin (api.max_entries_per_plugin)',
        });
        expect(f.send('Arena', { op: 'set_world_policy', world: 'a', policy: { sync: false } }).ok).toBe(true);
        expect(f.send('Other', { op: 'set_world_policy', world: 'b', policy: {} }).ok).toBe(true);
    });

    it('refuses plugins outside api.allowed once in the log, but still answers hello', () => {
        const f = fixture('[api]\nallowed = ["Arena"]\n');
        expect(f.send('Arena', { op: 'renew' }).ok).toBe(true);
        expect(f.send('Intruder', { op: 'set_world_policy', policy: { enabled: false } }).error.code).toBe(
            'not_allowed',
        );
        expect(f.send('Intruder', { op: 'get_player', player: 'Alice' }).error.code).toBe('not_allowed');
        expect(f.send('Intruder', { op: 'hello' }).api.allowed).toBe(false);
        expect(f.log.of('warn')).toHaveLength(1);
        expect(f.resolve('world').serving).toBe(true);
    });

    it('reports whether a player has the DH mod and the policy they get', () => {
        const f = fixture();
        f.send('Arena', { op: 'set_player_policy', player: 'Alice', policy: { render_distance: 12 } });
        expect(f.send('Arena', { op: 'get_player', player: 'Alice' })).toMatchObject({
            ok: true,
            dh: { detected: true, protocol: 16, session: true },
            world: 'world',
            resolved: { policy: { render_distance: 12 } },
        });
        expect(f.send('Arena', { op: 'get_player', player: 'Bob' })).toMatchObject({
            dh: { detected: false, protocol: null, session: false },
            world: null,
            resolved: null,
        });
    });

    it('turns malformed, unknown and other-version messages into error codes', () => {
        const f = fixture();
        const raw = (text: string) => decodeReply(f.api.handle('Arena', strToU8(text)));
        expect(raw('nope')).toMatchObject({ ok: false, error: { code: 'invalid_message' } });
        expect(raw('{"v":2,"op":"renew"}')).toMatchObject({
            ok: false,
            error: { code: 'unsupported_version' },
            supported: [1],
        });
        expect(raw('{"v":1,"op":"fly"}')).toMatchObject({ error: { code: 'unknown_op' } });
        expect(raw('{"v":1,"op":"set_world_policy","policy":{"render_distance":-1}}')).toMatchObject({
            error: { code: 'invalid_argument' },
        });
    });
});

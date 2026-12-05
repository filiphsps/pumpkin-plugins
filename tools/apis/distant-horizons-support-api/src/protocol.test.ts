import { strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
    decodeReply,
    decodeRequest,
    encodeReply,
    encodeRequest,
    globMatches,
    LIMITS,
    OPERATIONS,
    type Request,
} from './protocol.ts';

const raw = (value: unknown) => strToU8(JSON.stringify(value));
const errorOf = (value: unknown) => {
    const decoded = decodeRequest(raw(value));
    if (!('error' in decoded)) throw new Error('expected an error');
    return decoded.error;
};

describe('globMatches', () => {
    it.each([
        ['world', 'world', true],
        ['world', 'World', false],
        ['world', 'world_nether', false],
        ['arena_*', 'arena_1', true],
        ['arena_*', 'arena_', true],
        ['arena_*', 'xarena_1', false],
        ['*', '', true],
        ['a?c', 'abc', true],
        ['a?c', 'ac', false],
        ['*_jar*', 'world_in_a_jar', true],
        ['minecraft:*', 'minecraft:the_nether', true],
        ['*a*b', 'aaab', true],
        ['*a*b', 'aaac', false],
        ['a.b', 'axb', false],
    ])('%s against %s is %s', (pattern, value, expected) => {
        expect(globMatches(pattern, value)).toBe(expected);
    });
});

describe('decodeRequest', () => {
    it('round-trips every operation', () => {
        const requests: Request[] = [
            { op: 'hello' },
            { op: 'set_world_policy', world: 'arena_*', policy: { render_distance: 16, generation: false } },
            { op: 'set_world_policy', dimension: 'minecraft:the_nether', policy: { enabled: false }, ttl_seconds: 30 },
            { op: 'clear_world_policy', world: 'arena_*' },
            { op: 'set_player_policy', player: 'Alice', policy: { render_distance: 0 } },
            { op: 'clear_player_policy', player: 'Alice' },
            { op: 'clear_all' },
            { op: 'renew' },
            { op: 'list' },
            { op: 'get_policy', world: 'world', dimension: 'minecraft:overworld', player: 'Alice' },
            { op: 'get_player', player: 'Alice' },
        ];
        expect(new Set(requests.map(({ op }) => op))).toEqual(new Set(OPERATIONS));
        for (const request of requests) expect(decodeRequest(encodeRequest(request))).toEqual({ request });
    });

    it('answers hello whatever the version, so newer and older callers can probe', () => {
        expect(decodeRequest(raw({ op: 'hello' }))).toEqual({ request: { op: 'hello' } });
        expect(decodeRequest(raw({ v: 99, op: 'hello' }))).toEqual({ request: { op: 'hello' } });
    });

    it('refuses other operations of another version and names the supported one', () => {
        expect(decodeRequest(raw({ v: 2, op: 'renew' }))).toMatchObject({
            error: { code: 'unsupported_version' },
            supported: [1],
        });
        expect(errorOf({ op: 'renew' }).code).toBe('unsupported_version');
    });

    it('refuses malformed and oversized messages', () => {
        expect(decodeRequest(strToU8('{'))).toMatchObject({ error: { code: 'invalid_message' } });
        expect(errorOf([1, 2]).code).toBe('invalid_message');
        expect(errorOf(null).code).toBe('invalid_message');
        const big = new Uint8Array(LIMITS.messageBytes + 1).fill(32);
        expect(decodeRequest(big)).toMatchObject({ error: { code: 'invalid_message' } });
        expect(errorOf({ v: 1, op: 'teleport' })).toEqual({
            code: 'unknown_op',
            message: 'unknown operation "teleport"',
        });
        expect(errorOf({ v: 1 }).code).toBe('unknown_op');
    });

    it.each([
        [{ op: 'set_world_policy', world: 'bad world', policy: {} }, 'world must be'],
        [{ op: 'set_world_policy', world: 'x'.repeat(151), policy: {} }, 'world must be'],
        [{ op: 'set_world_policy', dimension: 'Minecraft:Overworld', policy: {} }, 'dimension must be'],
        [{ op: 'set_world_policy', policy: { render_distance: -1 } }, 'render_distance'],
        [{ op: 'set_world_policy', policy: { render_distance: 4097 } }, 'render_distance'],
        [{ op: 'set_world_policy', policy: { render_distance: 1.5 } }, 'render_distance'],
        [{ op: 'set_world_policy', policy: { enabled: 'no' } }, 'policy.enabled'],
        [{ op: 'set_world_policy', policy: { lods: false } }, 'unknown setting "lods"'],
        [{ op: 'set_world_policy', policy: [] }, 'policy must be an object'],
        [{ op: 'set_world_policy', policy: {}, ttl_seconds: 4 }, 'ttl_seconds'],
        [{ op: 'set_world_policy', policy: {}, ttl_seconds: 3601 }, 'ttl_seconds'],
        [{ op: 'set_player_policy', player: '', policy: {} }, 'player must be'],
        [{ op: 'set_player_policy', player: 'a\nb', policy: {} }, 'player must be'],
        [{ op: 'clear_player_policy', player: 'x'.repeat(65) }, 'player must be'],
        [{ op: 'get_policy', world: 'world' }, 'dimension must be'],
        [{ op: 'get_player' }, 'player must be'],
    ])('rejects %j with invalid_argument', (request, message) => {
        const error = errorOf({ v: 1, ...request });
        expect(error.code).toBe('invalid_argument');
        expect(error.message).toContain(message);
    });

    it('accepts the bounds of every limit', () => {
        const request = {
            op: 'set_world_policy',
            world: 'w'.repeat(LIMITS.world),
            policy: { render_distance: LIMITS.renderDistance },
            ttl_seconds: LIMITS.ttlSeconds.max,
        } as const;
        expect(decodeRequest(encodeRequest(request))).toEqual({ request });
        expect(
            decodeRequest(
                encodeRequest({ op: 'set_player_policy', player: 'p'.repeat(64), policy: {}, ttl_seconds: 5 }),
            ),
        ).toHaveProperty('request');
    });
});

describe('decodeReply', () => {
    it('reads successes and refusals', () => {
        expect(decodeReply(encodeReply({ ok: true, renewed: 2 }))).toEqual({ ok: true, renewed: 2 });
        expect(decodeReply(encodeReply({ ok: false, error: { code: 'not_allowed', message: 'no' } }))).toEqual({
            ok: false,
            error: { code: 'not_allowed', message: 'no' },
        });
    });

    it('does not mistake the PumpkinPIE refusal of older plugin releases for a reply', () => {
        expect(decodeReply(raw({ ok: false, error: 'Expansion callback refused' }))).toBeUndefined();
        expect(decodeReply(strToU8('not json'))).toBeUndefined();
    });
});

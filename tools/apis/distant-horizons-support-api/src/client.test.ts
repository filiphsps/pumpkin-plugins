import { describe, expect, it } from 'vitest';
import { DistantHorizonsSupportClient, RejectedError, UnavailableError } from './client.ts';
import { decodeRequest, encodeReply, type Reply, type Request } from './protocol.ts';

function setup(answer: (request: Request) => Reply | Error) {
    const sent: { recipient: string; request: Request }[] = [];
    const client = new DistantHorizonsSupportClient((recipient, bytes) => {
        const decoded = decodeRequest(bytes);
        if (!('request' in decoded)) throw new Error('client sent garbage');
        sent.push({ recipient, request: decoded.request });
        const reply = answer(decoded.request);
        if (reply instanceof Error) throw reply;
        return encodeReply(reply);
    });
    return { client, sent };
}

describe('DistantHorizonsSupportClient', () => {
    it('sends each call to the plugin and returns its answer', () => {
        const { client, sent } = setup((request) => {
            switch (request.op) {
                case 'set_world_policy':
                case 'set_player_policy':
                    return { ok: true, expires_in_seconds: request.ttl_seconds ?? 60 };
                case 'clear_world_policy':
                case 'clear_player_policy':
                    return { ok: true, removed: true };
                case 'renew':
                    return { ok: true, renewed: 2 };
                default:
                    return { ok: true, removed: 2 } as Reply;
            }
        });

        expect(client.setWorldPolicy({ world: 'lobby' }, { enabled: false })).toBe(60);
        expect(client.setPlayerPolicy('Alice', { render_distance: 8 }, 30)).toBe(30);
        expect(client.renew()).toBe(2);
        expect(client.clearWorldPolicy({ world: 'lobby' })).toBe(true);
        expect(client.clearPlayerPolicy('Alice')).toBe(true);
        expect(client.clearAll()).toBe(2);
        expect(client.list()).toEqual({ removed: 2 });
        expect(sent.map(({ recipient }) => recipient)).toEqual(Array(7).fill('DistantHorizonsSupportPumpkin'));
        expect(sent[1]?.request).toEqual({
            op: 'set_player_policy',
            player: 'Alice',
            policy: { render_distance: 8 },
            ttl_seconds: 30,
        });
    });

    it('reports a missing plugin, an older plugin and a refusal differently', () => {
        expect(() => setup(() => new Error('plugin not found')).client.hello()).toThrow(UnavailableError);

        const older = new DistantHorizonsSupportClient(() =>
            new TextEncoder().encode('{"ok":false,"error":"Expansion callback refused"}'),
        );
        expect(() => older.hello()).toThrow(UnavailableError);

        const { client } = setup(() => ({
            ok: false,
            error: { code: 'not_allowed', message: 'add it to api.allowed' },
        }));
        try {
            client.setWorldPolicy({}, { enabled: false });
            expect.unreachable();
        } catch (err) {
            expect(err).toBeInstanceOf(RejectedError);
            expect((err as RejectedError).code).toBe('not_allowed');
        }
    });
});

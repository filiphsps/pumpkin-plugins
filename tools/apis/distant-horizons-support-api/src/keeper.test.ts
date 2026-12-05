import { describe, expect, it } from 'vitest';
import { DistantHorizonsSupportClient } from './client.ts';
import { PolicyKeeper } from './keeper.ts';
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

describe('PolicyKeeper', () => {
    function keeperFixture() {
        let time = 0;
        let up = true;
        const held = new Map<string, Request>();
        const { client, sent } = setup((request) => {
            if (!up) return new Error('plugin not found');
            switch (request.op) {
                case 'set_world_policy':
                    held.set(`w:${request.world}`, request);
                    return { ok: true, expires_in_seconds: 60 };
                case 'set_player_policy':
                    held.set(`p:${request.player}`, request);
                    return { ok: true, expires_in_seconds: 60 };
                case 'clear_world_policy':
                    return { ok: true, removed: held.delete(`w:${request.world}`) };
                case 'clear_player_policy':
                    return { ok: true, removed: held.delete(`p:${request.player}`) };
                case 'renew':
                    return { ok: true, renewed: held.size };
                case 'clear_all': {
                    const removed = held.size;
                    held.clear();
                    return { ok: true, removed };
                }
                default:
                    return new Error('unexpected');
            }
        });
        const states: string[] = [];
        const keeper = new PolicyKeeper(
            client,
            () => time,
            (state) => states.push(state.kind),
        );
        return {
            keeper,
            sent,
            held,
            states,
            advance: (ms: number) => {
                time += ms;
            },
            setUp: (value: boolean) => {
                up = value;
            },
        };
    }

    it('sends at once, renews before expiry and clears everything on stop', () => {
        const f = keeperFixture();
        f.keeper.setWorld({ world: 'pockets' }, { enabled: false });
        f.keeper.setPlayer('Alice', { render_distance: 4 });
        expect(f.held.size).toBe(2);

        f.advance(19_999);
        f.keeper.tick();
        expect(f.sent.filter(({ request }) => request.op === 'renew')).toHaveLength(0);
        f.advance(1);
        f.keeper.tick();
        expect(f.sent.filter(({ request }) => request.op === 'renew')).toHaveLength(1);

        f.keeper.clearPlayer('Alice');
        expect([...f.held.keys()]).toEqual(['w:pockets']);
        f.keeper.stop();
        expect(f.held.size).toBe(0);
        expect(f.states).toEqual(['active']);
    });

    it('sends its policies again when the plugin loads late or forgot them', () => {
        const f = keeperFixture();
        f.setUp(false);
        f.keeper.setWorld({ world: 'pockets' }, { enabled: false });
        expect(f.keeper.state?.kind).toBe('unavailable');

        f.setUp(true);
        f.advance(5000);
        f.keeper.tick();
        expect(f.held.has('w:pockets')).toBe(true);

        // The plugin restarted and lost its state: renew reports fewer policies than wanted.
        f.held.clear();
        f.advance(20_000);
        f.keeper.tick();
        expect(f.held.has('w:pockets')).toBe(true);
        expect(f.states).toEqual(['unavailable', 'active']);
    });
});

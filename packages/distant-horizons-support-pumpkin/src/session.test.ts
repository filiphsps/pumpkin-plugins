import { MemoryFiles, MemoryLogger } from '@pumpkin-plugins/plugin-kit/testing';
import { describe, expect, it, vi } from 'vitest';
import { readSettings } from './config/load.ts';
import { LodCache } from './lod/cache.ts';
import { LodPolicies } from './policy/policies.ts';
import { Reader, Writer } from './protocol/bytes.ts';
import { encodeSection, packet } from './protocol/messages.ts';
import { type Peer, Sessions } from './session.ts';

function fixture(measureNow = () => 1000, now = () => 1000, config = '') {
    const files = new MemoryFiles(),
        log = new MemoryLogger();
    if (config) files.put('config.toml', config);
    const settings = readSettings(files, log);
    settings.blocks_per_tick = 16384;
    settings.packets_per_tick = 16;
    const policies = new LodPolicies(settings, measureNow);
    const cache = new LodCache(files, settings.memory_cache_entries, settings.disk_cache_entries),
        sessions = new Sessions(settings, cache, log, now, measureNow, policies);
    const sent: Uint8Array[] = [];
    const reports: string[] = [];
    let reads = 0;
    const peer: Peer = {
        name: 'Alice',
        level: 'world',
        dimension: 'minecraft:overworld',
        x: 32,
        z: 32,
        terrain: {
            minY: 0,
            height: 1,
            sample: () => {
                reads++;
                return { material: 'minecraft:plains_DH-BSW_minecraft:stone', skyLight: 15, blockLight: 0 };
            },
        },
        borderBounds: { minX: -1_000_000, maxX: 1_000_000, minZ: -1_000_000, maxZ: 1_000_000 },
        insideBorder: () => true,
        send: (bytes) => sent.push(bytes),
        report: (message) => reports.push(message),
    };
    const withPeer = (name: string, use: (p: Peer) => void) => {
        if (name !== peer.name) return false;
        use(peer);
        return true;
    };
    const peers = { withPeer, withTerrain: withPeer };
    const request = (tracker = 1, level = 'world', x = 0, timestamp?: number) => {
        const section = encodeSection(x, 0);
        return packet(7)
            .int(tracker)
            .string(level)
            .words(section.high, section.low)
            .bool(timestamp !== undefined)
            .bytes(timestamp === undefined ? new Uint8Array() : packet(0).timestamp(timestamp).finish().subarray(4))
            .finish();
    };
    sessions.receive(peer, packet(3).string(peer.dimension).finish());
    sent.length = 0;
    const ids = () =>
        sent.map((bytes) => {
            const r = new Reader(bytes);
            r.short();
            return r.short();
        });
    return {
        files,
        settings,
        cache,
        sessions,
        policies,
        peer,
        peers,
        sent,
        reports,
        request,
        ids,
        log,
        reads: () => reads,
    };
}

/** Adds a second Java player in the fixture's world, with its own DH session and sent packets. */
function joinPlayer(f: ReturnType<typeof fixture>, name: string) {
    const sent: Uint8Array[] = [];
    const player: Peer = { ...f.peer, name, send: (bytes) => sent.push(bytes) };
    const withPeer = (peerName: string, use: (peer: Peer) => void) => {
        const peer = peerName === f.peer.name ? f.peer : peerName === name ? player : undefined;
        if (!peer) return false;
        use(peer);
        return true;
    };
    f.sessions.receive(player, packet(3).string(player.dimension).finish());
    sent.length = 0;
    return { player, sent, peers: { withPeer, withTerrain: withPeer } };
}

function clientConfig(
    options: {
        plan?: number;
        generationDistance?: number;
        generationRate?: number;
        realTimeUpdates?: boolean;
        realTimeDistance?: number;
        sync?: boolean;
        syncDistance?: number;
        syncRate?: number;
        bandwidthKbps?: number;
    } = {},
): Uint8Array {
    return packet(4)
        .byte(options.plan ?? 2)
        .int(options.generationDistance ?? 128)
        .int(0)
        .int(0)
        .int(0)
        .int(options.generationRate ?? 20)
        .bool(options.realTimeUpdates ?? false)
        .int(options.realTimeDistance ?? 0)
        .bool(options.sync ?? true)
        .int(options.syncDistance ?? 128)
        .int(options.syncRate ?? 50)
        .int(options.bandwidthKbps ?? 0)
        .finish();
}

function readSessionConfig(bytes: Uint8Array) {
    const input = new Reader(bytes);
    input.short();
    if (input.short() !== 4) throw new Error('Expected a DH session config packet');
    const result = {
        plan: input.byte(),
        generationDistance: input.int(),
        generationCenterX: input.int(),
        generationCenterZ: input.int(),
        generationMaxRadius: input.int(),
        generationRate: input.int(),
        realTimeUpdates: input.bool(),
        realTimeDistance: input.int(),
        sync: input.bool(),
        syncDistance: input.int(),
        syncRate: input.int(),
        bandwidthKbps: input.int(),
    };
    input.end();
    return result;
}

describe('DH placeholder session snapshots', () => {
    it('reports scalar counters and matches active client names exactly', () => {
        const f = fixture();

        expect(f.sessions.placeholderSnapshot()).toEqual({
            clients: 1,
            pendingRequests: 0,
            workerTicks: 0,
            served: 0,
            rejected: 0,
            cancelled: 0,
            packetBytesSent: 0,
            cacheRefreshes: 0,
        });
        expect(f.sessions.hasClient('Alice')).toBe(true);
        expect(f.sessions.hasClient('alice')).toBe(false);

        f.sessions.receive(f.peer, f.request(1));
        expect(f.sessions.placeholderSnapshot().pendingRequests).toBe(1);
        f.sessions.receive(f.peer, packet(5).int(1).finish());
        f.sessions.receive(f.peer, f.request(2, 'another-world'));
        f.sessions.tick(f.peers);

        expect(f.sessions.placeholderSnapshot()).toEqual({
            clients: 1,
            pendingRequests: 0,
            workerTicks: 1,
            served: 0,
            rejected: 1,
            cancelled: 1,
            packetBytesSent: 0,
            cacheRefreshes: 0,
        });

        f.sessions.playerLeft('Alice');
        expect(f.sessions.hasClient('Alice')).toBe(false);
    });

    it('reports served packets, bytes sent and active background refreshes', () => {
        const f = fixture();
        f.settings.refresh_seconds = 0;
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.sessions.receive(f.peer, f.request(7));
        expect(f.sessions.placeholderSnapshot().pendingRequests).toBe(1);

        f.sessions.tick(f.peers);

        const snapshot = f.sessions.placeholderSnapshot();
        const sentBytes = f.sent.reduce((total, bytes) => total + bytes.length, 0);
        expect(f.ids()).toEqual([10, 8]);
        expect(snapshot).toMatchObject({
            clients: 1,
            pendingRequests: 0,
            workerTicks: 1,
            served: 1,
            rejected: 0,
            cancelled: 0,
            cacheRefreshes: 1,
        });
        expect(sentBytes).toBeGreaterThan(0);
        expect(snapshot.packetBytesSent).toBe(sentBytes);
    });
});

describe('DH protocol contracts', () => {
    it('acknowledges client configuration updates with negotiated request classes', () => {
        const f = fixture();
        f.settings.generation_requests_per_second = 19;
        f.settings.sync_requests_per_second = 10;
        f.settings.requests_per_player = 16;
        f.sent.length = 0;

        f.sessions.receive(
            f.peer,
            clientConfig({
                generationDistance: 64,
                generationRate: 100,
                sync: true,
                syncDistance: 256,
                syncRate: 100,
                bandwidthKbps: 500,
            }),
        );

        expect(f.ids()).toEqual([4]);
        expect(readSessionConfig(f.sent[0] ?? new Uint8Array())).toMatchObject({
            generationDistance: 64,
            generationRate: 16,
            sync: true,
            syncDistance: 128,
            syncRate: 10,
            bandwidthKbps: 500,
        });
    });

    it('serves sync requests while generation is disabled', () => {
        const f = fixture();
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.sent.length = 0;
        f.sessions.receive(f.peer, clientConfig({ plan: 3, sync: true }));
        f.sent.length = 0;

        f.sessions.receive(f.peer, f.request(7, 'world', 0, 0));
        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([10, 8]);
    });

    it('uses the client nearest-edge distance at positive and negative range boundaries', () => {
        const f = fixture();
        f.peer.x = 0;
        f.peer.z = 0;

        f.sessions.receive(f.peer, f.request(1, 'world', 32));
        f.sessions.receive(f.peer, f.request(2, 'world', -33));

        expect(f.ids()).toEqual([]);
        expect(f.sessions.status()).toContain('2 pending LOD request(s)');
    });

    it('preserves pending trackers and negotiated settings on a matching init', () => {
        const f = fixture();
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.sessions.receive(f.peer, f.request(42));
        f.sessions.receive(f.peer, clientConfig({ generationRate: 7, syncRate: 9 }));
        f.sessions.receive(f.peer, packet(3).string(f.peer.dimension).finish());
        f.sent.length = 0;

        f.sessions.tick(f.peers);

        expect(f.ids()).toContain(8);
        expect(f.sessions.status()).toContain('1 served');
    });

    it('does not write client-supplied control characters into debug logs', () => {
        const f = fixture();
        const dimension = 'minecraft:the_nether\n\u001b[2Jforged log line';

        f.sessions.receive(f.peer, packet(3).string(dimension).finish());

        const message = f.log.of('debug').at(-1) ?? '';
        expect(message).toBe('Ignored DH initialization for a dimension other than the current player dimension.');
    });

    it('continues cached delivery while forced capture work is active', () => {
        const f = fixture();
        f.peer.terrain.height = 16;
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.sessions.forceGenerate(f.peer, 96, 32);
        f.sessions.receive(f.peer, f.request());

        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([10, 8]);
        expect(f.reads()).toBeGreaterThan(0);
    });

    it('delivers a cached request while terrain misses wait with zero capture budget', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 64;
        f.cache.put('world:2:0', { updated: 1000, data: new Uint8Array(64).fill(3) });
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(f.peer, f.request(2, 'world', 1));
        f.sessions.receive(f.peer, f.request(3, 'world', 2));

        f.sessions.tick(f.peers, 45);

        expect(f.ids()).toEqual([10, 8]);
        expect(f.reads()).toBe(0);
        expect(f.sessions.status()).toContain('2 pending LOD request(s)');
        expect(f.sessions.status()).toContain('1 served');
    });

    it('lets a cached response bypass a full per-player capture slot', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 64;
        f.settings.requests_per_player = 1;
        f.cache.put('world:2:0', { updated: 1000, data: new Uint8Array(64).fill(3) });
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(f.peer, f.request(2, 'world', 1));
        f.sessions.tick(f.peers);
        f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('2 pending LOD request(s)');

        f.sessions.receive(f.peer, f.request(3, 'world', 2));
        f.sessions.tick(f.peers);

        expect(f.ids()).toContain(8);
        expect(f.sessions.status()).toContain('1 served');
        expect(f.sessions.status()).toContain('2 pending LOD request(s)');
    });

    it('adopts requests while an earlier response is queued and keeps that transfer on config changes', () => {
        const f = fixture();
        f.settings.cached_packets_per_tick = 0;
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.cache.put('world:1:0', { updated: 1000, data: new Uint8Array(64).fill(2) });
        f.sessions.receive(f.peer, f.request(10));
        f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('1 response(s)');

        f.sessions.receive(f.peer, f.request(10));
        expect(f.sessions.status()).toContain('1 response(s)');
        expect(f.ids()).toEqual([]);

        f.sessions.receive(f.peer, f.request(11, 'world', 1));
        expect(f.sessions.status()).toContain('1 pending LOD request(s)');
        f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('2 response(s)');

        f.sessions.receive(f.peer, clientConfig({ plan: 3 }));
        expect(f.sessions.status()).toContain('2 response(s)');
        f.settings.cached_packets_per_tick = 16;
        f.sessions.tick(f.peers);

        expect(f.ids()).toContain(4);
        expect(f.ids().filter((id) => id === 8)).toHaveLength(2);
        expect(f.sessions.status()).toContain('2 served');
    });

    it('applies and updates the nonzero client bandwidth limit during a transfer', () => {
        let now = 0;
        const f = fixture(
            () => now,
            () => now,
        );
        f.settings.cached_packets_per_tick = 1;
        f.cache.put('world:0:0', { updated: 0, data: new Uint8Array(60_000).fill(1) });
        f.sessions.receive(f.peer, clientConfig({ bandwidthKbps: 1 }));
        f.sent.length = 0;
        f.sessions.receive(f.peer, f.request());

        f.sessions.tick(f.peers);
        expect(f.sent).toHaveLength(0);

        now = 19_999;
        f.sessions.tick(f.peers);
        expect(f.sent).toHaveLength(0);

        now = 20_000;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([10]);
        expect(readFragment(f.sent[0] ?? new Uint8Array()).data).toHaveLength(19_987);

        f.sessions.receive(f.peer, clientConfig({ bandwidthKbps: 2 }));
        f.sent.length = 0;

        now = 35_006;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([]);

        now = 35_007;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([10]);
        expect(readFragment(f.sent[0] ?? new Uint8Array()).data).toHaveLength(30_000);

        now = 45_032;
        f.sent.length = 0;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([10]);
        expect(readFragment(f.sent[0] ?? new Uint8Array()).data).toHaveLength(10_013);

        now = 45_033;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([10, 8]);
    });

    it('resizes a buffered fragment before sending after a bandwidth decrease', () => {
        let now = 0;
        const f = fixture(
            () => now,
            () => now,
        );
        f.cache.put('world:0:0', { updated: 0, data: new Uint8Array(60_000).fill(1) });
        f.sessions.receive(f.peer, clientConfig({ bandwidthKbps: 2 }));
        f.sent.length = 0;
        f.sessions.receive(f.peer, f.request());

        f.sessions.tick(f.peers);
        now = 10_000;
        f.sessions.tick(f.peers);
        expect(f.sent).toHaveLength(0);

        f.sessions.receive(f.peer, clientConfig({ bandwidthKbps: 1 }));
        f.sent.length = 0;
        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([10]);
        expect(readFragment(f.sent[0] ?? new Uint8Array()).data).toHaveLength(19_987);
    });

    it('keeps competing clients assembling large responses before receiver timeout', () => {
        let now = 0;
        const f = fixture(
            () => now,
            () => now,
        );
        f.settings.refresh_seconds = 3600;
        f.cache.put('world:0:0', { updated: 0, data: new Uint8Array(60_000).fill(1) });
        f.cache.put('world:1:0', { updated: 0, data: new Uint8Array(60_000).fill(2) });
        const bobSent: Uint8Array[] = [];
        const bob: Peer = { ...f.peer, name: 'Bob', send: (bytes) => bobSent.push(bytes) };
        const withPeer = (name: string, use: (peer: Peer) => void) => {
            const peer = name === f.peer.name ? f.peer : name === bob.name ? bob : undefined;
            if (!peer) return false;
            use(peer);
            return true;
        };
        const peers = { withPeer, withTerrain: withPeer };
        f.sessions.receive(bob, packet(3).string(bob.dimension).finish());
        f.sessions.receive(f.peer, clientConfig({ bandwidthKbps: 1 }));
        f.sessions.receive(bob, clientConfig({ bandwidthKbps: 1 }));
        f.sent.length = 0;
        bobSent.length = 0;
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(bob, f.request(2, 'world', 1));

        const buffers = new Map<number, { lastAccess: number; chunks: Uint8Array[] }>();
        const completed = new Map<number, Uint8Array>();
        const expired: number[] = [];
        const receive = (messages: Uint8Array[], at: number) => {
            for (const message of messages) {
                const input = new Reader(message);
                input.short();
                const id = input.short();
                if (id === 10) {
                    const buffer = input.int();
                    const length = input.int();
                    const data = input.bytes(length);
                    const first = input.bool();
                    input.end();
                    let current = buffers.get(buffer);
                    if (current && at - current.lastAccess >= 30_000) {
                        buffers.delete(buffer);
                        expired.push(buffer);
                        current = undefined;
                    }
                    if (first) current = { lastAccess: at, chunks: [] };
                    if (!current) throw new Error('DH receiver buffer expired before the next fragment');
                    current.lastAccess = at;
                    current.chunks.push(data);
                    buffers.set(buffer, current);
                } else if (id === 8) {
                    const tracker = input.int();
                    expect(input.bool()).toBe(true);
                    const buffer = input.int();
                    input.int();
                    input.end();
                    const result = buffers.get(buffer);
                    if (!result || at - result.lastAccess >= 30_000) {
                        throw new Error('DH receiver had no complete buffer when the final response arrived');
                    }
                    completed.set(tracker, concat(result.chunks));
                }
            }
            messages.length = 0;
        };

        for (now = 0; now <= 70_000; now += 50) {
            f.sessions.tick(peers);
            receive(f.sent, now);
            receive(bobSent, now);
        }

        expect(expired).toEqual([]);
        expect(completed.get(1)).toEqual(new Uint8Array(60_000).fill(1));
        expect(completed.get(2)).toEqual(new Uint8Array(60_000).fill(2));
    }, 15_000);

    it('cancels an active transfer and releases its retained payload and send lock', () => {
        let now = 0;
        const f = fixture(
            () => now,
            () => now,
        );
        f.settings.cached_packets_per_tick = 1;
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(60_000).fill(1) });
        f.cache.put('world:1:0', { updated: 1000, data: new Uint8Array(64).fill(2) });
        f.sessions.receive(f.peer, clientConfig({ bandwidthKbps: 1 }));
        f.sent.length = 0;
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(f.peer, f.request(2, 'world', 1));
        f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('2 response(s)');

        now = 20_000;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([10]);
        expect(f.sessions.status()).toContain('60064 logical queued response bytes retained');

        f.sessions.receive(f.peer, packet(5).int(1).finish());
        expect(f.sessions.status()).toContain('1 cancelled');
        expect(f.sessions.status()).toContain('64 logical queued response bytes retained');

        now = 20_076;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([10]);
        now = 20_077;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([10, 10]);
        expect(readFragment(f.sent[1] ?? new Uint8Array()).data).toEqual(new Uint8Array(64).fill(2));
        now = 20_094;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([10, 10, 8]);
    });

    it('rotates transfer service so a small response finishes beside a large response', () => {
        const f = fixture();
        f.settings.cached_packets_per_tick = 1;
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(60_000).fill(1) });
        f.cache.put('world:1:0', { updated: 1000, data: new Uint8Array(64).fill(2) });
        const bobSent: Uint8Array[] = [];
        const bob: Peer = { ...f.peer, name: 'Bob', send: (bytes) => bobSent.push(bytes) };
        const withPeer = (name: string, use: (peer: Peer) => void) => {
            const peer = name === f.peer.name ? f.peer : name === bob.name ? bob : undefined;
            if (!peer) return false;
            use(peer);
            return true;
        };
        const peers = { withPeer, withTerrain: withPeer };
        f.sessions.receive(bob, packet(3).string(bob.dimension).finish());
        f.sent.length = 0;
        bobSent.length = 0;

        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(bob, f.request(2, 'world', 1));
        for (let tick = 0; tick < 4; tick++) f.sessions.tick(peers);

        const ids = bobSent.map((bytes) => {
            const input = new Reader(bytes);
            input.short();
            return input.short();
        });
        expect(ids).toContain(8);
        expect(f.sessions.status()).toContain('1 served');
    });

    it('finishes one response before continuing a different packet-budget lane', () => {
        const f = fixture();
        f.settings.packets_per_tick = 1;
        f.settings.cached_packets_per_tick = 1;
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(f.peer, f.request(2, 'world', 1));

        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([10]);
        expect(f.sessions.status()).toContain('2 response(s)');

        f.sent.length = 0;
        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([8, 10]);
        expect(f.sessions.status()).toContain('1 served');
    });
});

describe('DH sessions', () => {
    it('catches terrain preparation errors and backs off while keeping the DH request pending', () => {
        let now = 1000;
        const f = fixture(
            () => 1000,
            () => now,
        );
        let attempts = 0;
        f.peer.terrain.prepare = () => {
            attempts++;
            throw new Error('Chunk 0, 0 could not be checked');
        };
        f.sessions.receive(f.peer, f.request());

        f.sessions.tick(f.peers);
        f.sessions.tick(f.peers);
        now += 999;
        f.sessions.tick(f.peers);

        expect(attempts).toBe(1);
        expect(f.sessions.status()).toContain('1 pending LOD request(s)');
        expect(f.ids()).toEqual([]);

        now += 1;
        f.sessions.tick(f.peers);

        expect(attempts).toBe(2);
        expect(f.sessions.status()).toContain('1 pending LOD request(s)');
        expect(f.ids()).toEqual([]);

        now += 1999;
        f.sessions.tick(f.peers);
        expect(attempts).toBe(2);

        now += 1;
        f.sessions.tick(f.peers);
        expect(attempts).toBe(3);
        expect(f.sessions.status()).toContain('1 pending LOD request(s)');
        expect(f.ids()).toEqual([]);
    });

    it('backs off unavailable requests at zero capture budget and still serves cached data', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 64;
        f.settings.pending_requests = 32;
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        let prepareCalls = 0;
        f.peer.terrain.prepare = () => {
            prepareCalls++;
            return { status: 'unavailable', reason: 'Chunk is not loaded' };
        };
        let tracker = 1;
        for (let x = -8; x <= 8; x++) {
            if (x === 0) continue;
            f.sessions.receive(f.peer, f.request(tracker++, 'world', x));
        }

        for (let tick = 0; tick < 600; tick++) f.sessions.tick(f.peers, 45);

        expect(f.sessions.status()).toContain('16 pending LOD request(s)');
        expect(prepareCalls).toBe(16);
        expect(f.reads()).toBe(0);
        expect(f.ids()).toEqual([]);
        expect(f.cache.has('world:0:0')).toBe(true);

        f.sent.length = 0;
        f.sessions.receive(f.peer, f.request(25));
        f.sessions.tick(f.peers, 45);

        expect(f.ids()).toEqual([10, 8]);
        expect(prepareCalls).toBe(16);
    });

    it('restarts a partial capture after unavailable terrain becomes available again', () => {
        let now = 1000;
        const f = fixture(
            () => 1000,
            () => now,
        );
        f.settings.blocks_per_tick = 64;
        let available = true;
        let attempts = 0;
        f.peer.terrain.prepare = () => {
            attempts++;
            return available ? { status: 'ready' } : { status: 'unavailable', reason: 'Chunk became unloaded' };
        };
        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers, 0);
        expect(f.reads()).toBe(64);
        available = false;

        f.sessions.tick(f.peers, 45);

        expect(f.ids()).toEqual([]);
        expect(f.reads()).toBe(64);
        expect(f.cache.has('world:0:0')).toBe(false);
        expect(f.sessions.status()).toContain('1 pending LOD request(s)');
        expect(f.sessions.status()).not.toContain('Capturing world 0, 0');

        now += 1000;
        available = true;
        f.sessions.tick(f.peers, 0);

        expect(attempts).toBe(3);
        expect(f.reads()).toBe(128);
        expect(f.sessions.status()).toContain('Capturing world 0, 0: 1.6%');
    });

    it('runs forced captures at their fixed budget ahead of DH capture work', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 64;
        f.peer.terrain.height = 16;
        f.sessions.receive(f.peer, f.request());

        expect(f.sessions.forceGenerate(f.peer, 32, 32)).toEqual({
            centerX: 0,
            centerZ: 0,
            radius: 0,
            sections: 1,
        });
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(32768);
        expect(f.sessions.status()).toContain('Forced LOD capture for Alice: 50%');
        expect(f.sessions.status()).toContain('Forced budget up to 32768 block samples/tick');
        expect(f.sessions.status()).toContain('ordinary capture sampling paused');
        expect(f.reports.at(-1)).toContain('50%');

        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(65536);
        expect(f.sessions.status()).not.toContain('Forced LOD capture');
        expect(f.reports.at(-1)).toContain('complete: 1 built, 0 skipped');

        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(65536);
        expect(f.sessions.status()).toContain('1 served');
    });

    it('cancels forced work when its owner disconnects', () => {
        const f = fixture();
        f.peer.terrain.height = 16;
        f.sessions.forceGenerate(f.peer, 32, 32);
        f.sessions.tick(f.peers);
        f.sessions.playerLeft('Alice');
        f.sessions.tick(f.peers);

        expect(f.sessions.status()).not.toContain('Forced LOD capture');
        expect(f.reads()).toBe(32768);
    });

    it('runs forced captures for an operator without a DH session channel', () => {
        const f = fixture();
        f.peer.terrain.height = 16;
        f.sessions.forceGenerate(f.peer, 32, 32);
        const bedrockPeers = { withPeer: () => false, withTerrain: f.peers.withTerrain };

        f.sessions.tick(bedrockPeers);

        expect(f.reads()).toBe(32768);
        expect(f.sessions.status()).toContain('Forced LOD capture for Alice: 50%');
    });
    it('ends only the failing DH session when a player callback throws', () => {
        const f = fixture();
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.sessions.receive(f.peer, f.request());
        f.peer.send = () => {
            throw new Error('connection closed');
        };

        expect(() => f.sessions.tick(f.peers)).not.toThrow();

        expect(f.sessions.hasClient('Alice')).toBe(false);
        expect(f.log.of('warn').join('\n')).toContain('connection closed');
    });
    it('cancels forced work with the real reason when terrain access throws', () => {
        const f = fixture();
        f.peer.terrain.height = 16;
        f.sessions.forceGenerate(f.peer, 32, 32);
        const failing = {
            withPeer: f.peers.withPeer,
            withTerrain: () => {
                throw new Error('world unavailable');
            },
        };

        expect(() => f.sessions.tick(failing)).not.toThrow();

        expect(f.sessions.status()).not.toContain('Forced LOD capture');
        expect(f.log.of('warn').join('\n')).toContain('world unavailable');
        expect(f.log.of('info').join('\n')).not.toContain('no longer available');
    });
    it('keeps forced work running when only the DH protocol session closes', () => {
        const f = fixture();
        f.peer.terrain.height = 16;
        f.sessions.forceGenerate(f.peer, 32, 32);
        f.sessions.receive(f.peer, packet(1).string('client leaving').finish());

        expect(f.sessions.status()).toContain('Forced LOD capture for Alice');
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(32768);
    });

    it('backs off repeated requests for an unloaded section without sending rejection packets', () => {
        const f = fixture();
        const prepare = vi.fn(() => ({ status: 'unavailable' as const, reason: 'Chunk 3, 3 is not loaded' }));
        f.peer.terrain.prepare = prepare;
        f.sessions.receive(f.peer, f.request());
        f.sessions.receive(f.peer, f.request(2));
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(0);
        expect(f.sessions.status()).toContain('2 pending LOD request(s)');
        expect(f.sessions.status()).toContain('1 worker tick(s), 0 served, 0 rejected');
        f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('2 pending LOD request(s)');
        expect(prepare).toHaveBeenCalledOnce();
        expect(f.ids()).toEqual([]);
    });
    it('waits for terrain preparation and retries before sampling', () => {
        let now = 1000;
        const f = fixture(
            () => 1000,
            () => now,
        );
        let attempts = 0;
        f.peer.terrain.prepare = () => {
            attempts++;
            return attempts === 1 ? { status: 'pending' } : { status: 'ready' };
        };

        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(0);
        expect(f.sessions.status()).toContain('1 pending');
        expect(attempts).toBe(1);

        now += 1000;
        f.sessions.tick(f.peers);
        expect(attempts).toBe(3);
        expect(f.reads()).toBe(4096);
        expect(f.sessions.status()).toContain('1 served');
    });
    it('rechecks loaded chunks before continuing a capture on the next tick', () => {
        let now = 1000;
        const f = fixture(
            () => 1000,
            () => now,
        );
        f.settings.blocks_per_tick = 64;
        let attempts = 0;
        f.peer.terrain.prepare = () =>
            ++attempts === 2 ? { status: 'unavailable', reason: 'Chunk unloaded' } : { status: 'ready' };

        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(64);
        expect(f.sessions.status()).toContain('1 pending');

        f.sessions.tick(f.peers);
        expect(attempts).toBe(2);
        expect(f.reads()).toBe(64);
        expect(f.sessions.status()).toContain('1 pending');
        expect(f.sessions.status()).not.toContain('Capturing world 0, 0');

        now += 1000;
        f.sessions.tick(f.peers);
        expect(attempts).toBe(3);
        expect(f.reads()).toBe(128);
        expect(f.sessions.status()).toContain('Capturing world 0, 0: 1.6%');
    });
    it('rechecks loaded chunks before serving a completed capture', () => {
        let now = 1000;
        const f = fixture(
            () => 1000,
            () => now,
        );
        let attempts = 0;
        f.peer.terrain.prepare = () =>
            ++attempts === 2 ? { status: 'unavailable', reason: 'Chunk unloaded' } : { status: 'ready' };

        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers);

        expect(attempts).toBe(2);
        expect(f.reads()).toBe(4096);
        expect(f.sessions.status()).toContain('1 pending');
        expect(f.sessions.status()).toContain('0 served, 0 rejected');
        expect(f.ids()).toEqual([]);

        now += 1000;
        f.sessions.tick(f.peers);
        expect(attempts).toBe(4);
        expect(f.sessions.status()).toContain('0 pending');
        expect(f.sessions.status()).toContain('1 served');
    });
    it('shows capture progress and distinguishes cancellations from completed work', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 64;
        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('Capturing world 0, 0: 1.6%');
        f.sessions.receive(f.peer, packet(5).int(1).finish());
        expect(f.sessions.status()).toContain('1 cancelled');
        expect(f.sessions.status()).not.toContain('Capturing');
        f.settings.blocks_per_tick = 16384;
        f.sessions.receive(f.peer, f.request(2));
        f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('1 served');
    });
    it('shows capture progress for a later request while an earlier one waits for terrain', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 64;
        f.peer.terrain.prepare = (region) => (region.originX === 0 ? { status: 'pending' } : { status: 'ready' });
        f.sessions.receive(f.peer, f.request(1, 'world', 0));
        f.sessions.receive(f.peer, f.request(2, 'world', 1));

        f.sessions.tick(f.peers);

        expect(f.sessions.status()).toContain('Capturing world 1, 0: 1.6%');
    });
    it('stops pending captures and drops queued transfers when the client disables LOD requests', () => {
        const disabled = packet(4)
            .byte(3)
            .int(16)
            .int(0)
            .int(0)
            .int(0)
            .int(0)
            .bool(false)
            .int(0)
            .bool(false)
            .int(16)
            .int(0)
            .int(0)
            .finish();

        const pending = fixture();
        pending.settings.blocks_per_tick = 64;
        pending.sessions.receive(pending.peer, pending.request());
        pending.sessions.tick(pending.peers);
        expect(pending.sessions.status()).toContain('1 pending');

        pending.sessions.receive(pending.peer, disabled);
        expect(pending.sessions.status()).toContain('0 pending');
        expect(pending.sessions.status()).not.toContain('Capturing');
        expect(pending.ids()).toContain(6);
        const readsAfterDisable = pending.reads();
        pending.sessions.tick(pending.peers);
        expect(pending.reads()).toBe(readsAfterDisable);

        pending.sent.length = 0;
        pending.sessions.receive(pending.peer, pending.request(2));
        expect(pending.ids()).toEqual([6]);
        expect(pending.sessions.status()).toContain('LOD requests disabled by client');

        const queued = fixture();
        queued.settings.cached_packets_per_tick = 0;
        queued.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        queued.sessions.receive(queued.peer, queued.request());
        queued.sessions.tick(queued.peers);
        expect(queued.sessions.status()).not.toContain('0 queued packet(s)');

        queued.sessions.receive(queued.peer, disabled);
        expect(queued.sessions.status()).toContain('1 response(s)');
        queued.settings.cached_packets_per_tick = 16;
        queued.sessions.tick(queued.peers);
        expect(queued.sessions.status()).toContain('1 served');
    });
    it('drops a pending capture when a client closes its session', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 64;
        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(64);

        f.sessions.receive(f.peer, packet(1).string('client leaving').finish());
        f.sessions.tick(f.peers);

        expect(f.reads()).toBe(64);
        expect(f.sessions.status()).toContain('0 Distant Horizons client(s), 0 pending LOD request(s)');
    });
    it('drains two full-height captures at the default tick budget instead of scanning empty sky', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 2048;
        f.settings.packets_per_tick = 2;
        f.peer.terrain = {
            minY: 0,
            height: 384,
            prepare: () => ({ status: 'ready' as const }),
            top: () => 3,
            sample: (_x, y) => ({
                material: `minecraft:plains_DH-BSW_minecraft:${y > 3 ? 'air' : 'stone'}`,
                skyLight: 15,
                blockLight: 0,
            }),
        };
        f.sessions.receive(f.peer, f.request());
        f.sessions.receive(f.peer, f.request(2, 'world', 1));
        expect(f.sessions.status()).toContain('2 pending');
        for (let tick = 0; tick < 40; tick++) f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('0 pending');
        expect(f.sessions.status()).toContain('2 served');
        expect(f.sessions.status()).toContain('0 queued packet(s)');
        expect(f.files.list('cache')).toHaveLength(2);
        expect(f.ids().filter((id) => id === 8)).toHaveLength(2);
    });
    it('captures a section once when its player asks for it again during the capture', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 1024;
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.tick(f.peers);
        f.sessions.receive(f.peer, f.request(2));

        for (let tick = 0; tick < 8; tick++) f.sessions.tick(f.peers);

        expect(answered(f.sent)).toEqual([1, 2]);
        expect(f.reads()).toBe(4096);
    });
    it('captures a section once when two players ask for it', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 1024;
        const bob = joinPlayer(f, 'Bob');
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(bob.player, f.request(2));

        for (let tick = 0; tick < 8; tick++) f.sessions.tick(bob.peers);

        expect(answered(f.sent)).toEqual([1]);
        expect(answered(bob.sent)).toEqual([2]);
        expect(f.reads()).toBe(4096);
    });
    it('captures for a waiting request when the capture it waited for is cancelled', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 1024;
        const bob = joinPlayer(f, 'Bob');
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(bob.player, f.request(2));
        f.sessions.tick(bob.peers);
        f.sessions.receive(f.peer, packet(5).int(1).finish());

        for (let tick = 0; tick < 8; tick++) f.sessions.tick(bob.peers);

        expect(answered(bob.sent)).toEqual([2]);
    });
    it('scales capture work with server MSPT and the measured cost of block samples', () => {
        const times = [0, 0, 0, 0, 5, 5, 5, 5, 10, 10];
        const f = fixture(() => times.shift() ?? 10);
        f.settings.blocks_per_tick = 32768;
        let reads = 0;
        f.peer.terrain = {
            minY: 0,
            height: 10,
            sample: () => {
                reads++;
                return { material: 'minecraft:plains_DH-BSW_minecraft:stone', skyLight: 15, blockLight: 0 };
            },
        };
        f.sessions.receive(f.peer, f.request());

        f.sessions.tick(f.peers, 45);
        expect(reads).toBe(0);
        expect(f.sessions.status()).toContain('Capture budget 0/32768');

        f.sessions.tick(f.peers, 0);
        expect(reads).toBe(8192);
        expect(f.sessions.status()).toContain('Capture budget 8192/32768');

        f.sessions.tick(f.peers, 0);
        expect(reads).toBe(40960);
        expect(f.sessions.status()).toContain('1 served');
        expect(f.sessions.status()).toContain('Capture budget 32768/32768');
    });
    it('measures capture cost from block sampling alone, not from storing the result', () => {
        let clock = 0;
        const f = fixture(() => clock);
        f.peer.terrain.sample = () => {
            clock += 0.001;
            return { material: 'minecraft:plains_DH-BSW_minecraft:stone', skyLight: 15, blockLight: 0 };
        };
        const put = f.cache.put.bind(f.cache);
        f.cache.put = (key, value) => {
            clock += 1000;
            put(key, value);
        };
        f.sessions.receive(f.peer, f.request());

        f.sessions.tick(f.peers, 0);
        f.sessions.tick(f.peers, 0);

        expect(f.ids()).toContain(10);
        expect(f.sessions.status()).toContain('Capture budget 16384/16384');
    });
    it('captures loaded terrain, sends split data and reuses the persisted capture', () => {
        const f = fixture();
        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(4096);
        expect(f.ids().at(-1)).toBe(8);
        expect(f.ids()).toContain(10);
        const diskCache = new LodCache(f.files, 0, f.settings.disk_cache_entries);
        const restarted = new Sessions(f.settings, diskCache, new MemoryLogger(), () => 1000);
        f.sent.length = 0;
        restarted.receive(f.peer, packet(3).string(f.peer.dimension).finish());
        f.sent.length = 0;
        restarted.receive(f.peer, f.request(2));
        restarted.tick(f.peers);
        expect(f.reads()).toBe(4096);
        expect(f.ids()).toContain(10);
        expect(f.ids().at(-1)).toBe(8);
        expect(f.files.list('cache')).toHaveLength(1);
    });
    it('logs the location when it sends a generated LOD to a DH client', () => {
        const f = fixture();
        f.sessions.receive(f.peer, f.request(17, 'world', 2));

        f.sessions.tick(f.peers);

        expect(
            f.log
                .of('debug')
                .join('\n')
                // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI color codes start with the ESC control character.
                .replace(/\u001b\[[0-9;]*m/g, ''),
        ).toContain('Sent captured LOD to Alice for world section 2, 0 (origin 128, 0 blocks)');
    });
    it('drains disk-cached transfers within the separately configured fast budget', () => {
        const f = fixture();
        f.settings.packets_per_tick = 1;
        f.settings.cached_packets_per_tick = 5;
        const diskCache = new LodCache(f.files, 0, f.settings.disk_cache_entries);
        diskCache.put('world:0:0', { updated: 1000, data: new Uint8Array(90_001).fill(7) });
        const restarted = new Sessions(f.settings, diskCache, new MemoryLogger(), () => 1000);
        restarted.receive(f.peer, packet(3).string(f.peer.dimension).finish());
        f.sent.length = 0;

        restarted.receive(f.peer, f.request());
        restarted.tick(f.peers);

        expect(f.reads()).toBe(0);
        expect(f.ids()).toEqual([10, 10, 10, 10, 8]);
        expect(restarted.status()).toContain('0 queued packet(s)');
    });
    it('serves multiple cached LODs for one player in a tick within the cached packet budget', () => {
        const f = fixture();
        f.settings.cached_requests_per_tick = 2;
        f.settings.cached_packets_per_tick = 4;
        const diskCache = new LodCache(f.files, 0, f.settings.disk_cache_entries);
        diskCache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        diskCache.put('world:1:0', { updated: 1000, data: new Uint8Array(64).fill(2) });
        const sessions = new Sessions(f.settings, diskCache, new MemoryLogger(), () => 1000);
        sessions.receive(f.peer, packet(3).string(f.peer.dimension).finish());
        f.sent.length = 0;

        sessions.receive(f.peer, f.request(1));
        sessions.receive(f.peer, f.request(2, 'world', 1));
        sessions.tick(f.peers);

        expect(f.reads()).toBe(0);
        expect(f.ids()).toEqual([10, 8, 10, 8]);
        expect(sessions.status()).toContain('2 served');
        expect(sessions.status()).toContain('0 pending LOD request(s)');
    });
    it('serves an expired cached LOD before refreshing it in the background', () => {
        const f = fixture();
        f.settings.refresh_seconds = 1;
        f.settings.blocks_per_tick = 16384;
        f.peer.terrain.height = 1;
        let chunksReady = false;
        f.peer.terrain.prepare = () => (chunksReady ? { status: 'ready' } : { status: 'pending' });
        const cache = new LodCache(f.files, 0, f.settings.disk_cache_entries);
        cache.put('world:0:0', { updated: 0, data: new Uint8Array(64).fill(1) });
        const sessions = new Sessions(f.settings, cache, new MemoryLogger(), () => 1000);
        sessions.receive(f.peer, packet(3).string(f.peer.dimension).finish());
        f.sent.length = 0;

        sessions.receive(f.peer, f.request());
        sessions.tick(f.peers);

        expect(f.ids()).toEqual([10, 8]);
        expect(f.reads()).toBe(0);

        chunksReady = true;
        sessions.tick(f.peers);

        expect(f.reads()).toBe(4096);
        expect(cache.get('world:0:0')?.updated).toBe(1000);
    });
    it('serves cached requests from multiple players in one tick within both configured limits', () => {
        const f = fixture();
        f.settings.cached_requests_per_tick = 2;
        f.settings.cached_packets_per_tick = 4;
        const diskCache = new LodCache(f.files, 0, f.settings.disk_cache_entries);
        diskCache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        diskCache.put('world:1:0', { updated: 1000, data: new Uint8Array(64).fill(2) });
        diskCache.put('world:2:0', { updated: 1000, data: new Uint8Array(64).fill(3) });
        const sessions = new Sessions(f.settings, diskCache, new MemoryLogger(), () => 1000);
        const bobSent: Uint8Array[] = [];
        const bob: Peer = { ...f.peer, name: 'Bob', send: (bytes) => bobSent.push(bytes) };
        const carolSent: Uint8Array[] = [];
        const carol: Peer = { ...f.peer, name: 'Carol', send: (bytes) => carolSent.push(bytes) };
        const withPeer = (name: string, use: (peer: Peer) => void) => {
            const peer =
                name === f.peer.name ? f.peer : name === bob.name ? bob : name === carol.name ? carol : undefined;
            if (!peer) return false;
            use(peer);
            return true;
        };
        const peers = { withPeer, withTerrain: withPeer };
        sessions.receive(f.peer, packet(3).string(f.peer.dimension).finish());
        sessions.receive(bob, packet(3).string(bob.dimension).finish());
        sessions.receive(carol, packet(3).string(carol.dimension).finish());
        f.sent.length = 0;
        bobSent.length = 0;
        carolSent.length = 0;

        sessions.receive(f.peer, f.request(1));
        sessions.receive(bob, f.request(2, 'world', 1));
        sessions.receive(carol, f.request(3, 'world', 2));
        sessions.tick(peers);

        const ids = (sent: Uint8Array[]) =>
            sent.map((bytes) => {
                const reader = new Reader(bytes);
                reader.short();
                return reader.short();
            });
        expect(f.reads()).toBe(0);
        expect(ids(f.sent)).toEqual([10, 8]);
        expect(ids(bobSent)).toEqual([10, 8]);
        expect(carolSent).toHaveLength(0);
        expect(sessions.status()).toContain('1 pending LOD request(s)');
        expect(sessions.status()).toContain('2 served');

        f.settings.cached_requests_per_tick = 3;
        sessions.tick(peers);

        expect(ids(carolSent)).toEqual([10, 8]);
        expect(sessions.status()).toContain('0 pending LOD request(s)');
        expect(sessions.status()).toContain('3 served');
    });
    it('falls back to a saved capture when an expired section is no longer loaded', () => {
        const f = fixture();
        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers);
        f.sent.length = 0;
        f.settings.refresh_seconds = 0;
        f.peer.terrain.sample = () => {
            throw new Error('Chunk unloaded');
        };
        f.sessions.receive(f.peer, f.request(2));
        f.sessions.tick(f.peers);
        expect(f.ids()).toContain(10);
        expect(f.ids().at(-1)).toBe(8);
        expect(f.sessions.status()).toContain('0 pending');
    });
    it('rejects invalid requests and applies the combined queue capacity', () => {
        const f = fixture();
        f.sessions.receive(f.peer, f.request(1, 'other'));
        expect(f.ids()).toEqual([6]);
        f.sent.length = 0;
        f.sessions.receive(f.peer, f.request(2, 'world', 100));
        expect(f.ids()).toEqual([6]);
        f.peer.insideBorder = () => false;
        f.sessions.receive(f.peer, f.request(3));
        expect(f.ids()).toEqual([6, 6]);
        f.peer.insideBorder = () => true;
        f.sent.length = 0;
        f.settings.pending_requests = 2;
        f.sessions.receive(f.peer, f.request(4));
        f.sessions.receive(f.peer, f.request(5));
        f.sessions.receive(f.peer, f.request(6));
        expect(f.ids()).toEqual([6]);
        expect(f.sessions.status()).toContain('2 pending');
    });
    it('reports the actual reason when a queued request stops being valid', () => {
        const f = fixture();
        f.sessions.receive(f.peer, f.request());
        f.peer.insideBorder = () => false;

        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([6]);
        expect(f.sessions.status()).toContain('Last rejection: Section outside request range or world border.');
    });
    it('cancels requests, forgets disconnected clients and refuses unloaded terrain', () => {
        const f = fixture();
        f.sessions.receive(f.peer, f.request());
        f.sessions.receive(f.peer, packet(5).int(1).finish());
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(0);
        f.peer.terrain.sample = () => {
            throw new Error('Chunk unloaded');
        };
        f.sessions.receive(f.peer, f.request(2));
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([6]);
        expect(f.files.list('cache')).toHaveLength(0);
        f.sessions.endSession('Alice');
        expect(f.sessions.status()).toContain('0 Distant Horizons client');
    });
    it('serves a queued request after a block change in its section without rejecting it', () => {
        const f = fixture();
        f.sessions.receive(f.peer, f.request());
        f.sessions.changed('world', 10, 10);

        f.sessions.tick(f.peers);
        f.sessions.tick(f.peers);

        expect(f.ids()).not.toContain(6);
        expect(f.ids()).toContain(10);
        expect(f.sessions.status()).toContain('1 served, 0 rejected');
    });
    it('enforces work and transfer budgets and restarts captures after changes', () => {
        const f = fixture();
        f.settings.blocks_per_tick = 64;
        f.sessions.receive(f.peer, f.request());
        f.sessions.tick(f.peers);
        expect(f.reads()).toBe(64);
        expect(f.sent).toHaveLength(0);
        f.sessions.changedMany('world', [
            { x: 0, z: 0 },
            { x: 63, z: 63 },
        ]);
        f.sessions.tick(f.peers);
        expect(f.sent).toHaveLength(0);
        expect(f.sessions.status()).toContain('Capturing world 0, 0: 1.6%');
        expect(f.files.list('cache')).toHaveLength(0);
        f.sessions.receive(f.peer, packet(5).int(1).finish());
        f.settings.blocks_per_tick = 16384;
        f.settings.packets_per_tick = 1;
        f.sessions.receive(f.peer, f.request(2));
        f.sessions.tick(f.peers);
        expect(f.sent).toHaveLength(1);
        f.sessions.receive(f.peer, f.request(3));
        expect(f.ids().at(-1)).toBe(10);
        expect(f.sessions.status()).toContain('1 pending LOD request(s)');
        for (let tick = 0; tick < 4; tick++) f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('2 served');
    });
    it('deduplicates bulk mutations by LOD section and preserves neighboring cache entries', () => {
        const f = fixture();
        f.cache.put('world:0:0', { updated: 1, data: new Uint8Array(64).fill(1) });
        f.cache.put('world:1:0', { updated: 1, data: new Uint8Array(64).fill(2) });
        const changed = vi.spyOn(f.sessions, 'changed');

        f.sessions.changedMany('world', [
            { x: 0, z: 0 },
            { x: 63, z: 63 },
            { x: 24, z: 32 },
        ]);

        expect(changed).toHaveBeenCalledOnce();
        expect(f.cache.has('world:0:0')).toBe(false);
        expect(f.cache.has('world:1:0')).toBe(true);
    });
    it('closes sessions in a world without a known height and names the setting once', () => {
        const f = fixture();
        f.peer.level = 'custom';
        f.peer.dimension = 'example:custom';
        f.peer.terrain.height = 0;
        const init = packet(3).string('example:custom').finish();

        f.sessions.receive(f.peer, init);
        f.sessions.receive(f.peer, init);

        expect(f.sessions.hasClient('Alice')).toBe(false);
        expect(f.ids()).toEqual([1, 1]);
        expect(f.log.of('warn')).toHaveLength(1);
        expect(f.log.of('warn')[0]).toContain('[worlds."custom"]');
    });
    it('warns once with both protocol numbers when a client uses another DH protocol', () => {
        const f = fixture();
        const otherProtocol = new Writer().short(15).short(3).string('minecraft:overworld').finish();

        f.sessions.receive(f.peer, otherProtocol);
        f.sessions.receive(f.peer, otherProtocol);

        expect(f.log.of('warn')).toHaveLength(1);
        expect(
            // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI color codes start with the ESC control character.
            f.log.of('warn')[0]?.replace(/\u001b\[[0-9;]*m/g, ''),
        ).toMatch(/\b15\b.*\b16\b/);
        expect(f.sessions.hasClient('Alice')).toBe(false);
        const close = new Reader(f.sent[0] ?? new Uint8Array());
        close.short();
        expect(close.short()).toBe(1);
        expect(close.string()).not.toContain('RangeError');
    });
    it('moves the session on a world change without closing it, and closes malformed sessions', () => {
        const f = fixture();
        f.sessions.receive(f.peer, f.request());
        f.peer.level = 'world_nether';
        f.peer.dimension = 'minecraft:the_nether';
        f.sessions.tick(f.peers);
        // A close would end the client's DH session until it reconnects; reject the old world's request instead.
        expect(f.ids()).toEqual([6, 2, 4]);
        expect(f.sessions.status()).toContain('0 pending');
        expect(f.sessions.hasClient('Alice')).toBe(true);
        f.sent.length = 0;
        f.sessions.receive(f.peer, new Uint8Array([0]));
        expect(f.ids()).toEqual([1]);
        expect(f.sessions.status()).toContain('0 Distant Horizons client');
    });
});

describe('DH LOD policies', () => {
    const init = (f: ReturnType<typeof fixture>) =>
        f.sessions.receive(f.peer, packet(3).string(f.peer.dimension).finish());
    const configs = (sent: Uint8Array[]) =>
        sent.filter((bytes) => new Reader(bytes.subarray(2)).short() === 4).map((bytes) => readSessionConfig(bytes));
    const rejection = (bytes: Uint8Array | undefined) => {
        const input = new Reader(bytes ?? new Uint8Array());
        input.short();
        if (input.short() !== 6) throw new Error('Expected a DH rejection');
        return { tracker: input.int(), kind: input.int(), reason: input.string() };
    };

    it('sends the same configuration as before when nothing is configured', () => {
        const f = fixture();
        init(f);

        expect(f.ids()).toEqual([2, 4]);
        expect(readSessionConfig(f.sent[1] ?? new Uint8Array())).toEqual({
            plan: 2,
            generationDistance: 128,
            generationCenterX: 0,
            generationCenterZ: 0,
            generationMaxRadius: 0,
            generationRate: 16,
            realTimeUpdates: false,
            realTimeDistance: 0,
            sync: true,
            syncDistance: 128,
            syncRate: 16,
            bandwidthKbps: 0,
        });
    });

    it('announces a world with LODs off, turns every request class off and captures nothing there', () => {
        const f = fixture(undefined, undefined, '[world_policies.main]\nworld = "world"\nenabled = false\n');
        f.peer.terrain.height = 0;
        init(f);

        expect(f.ids()).toEqual([2, 4]);
        expect(f.sessions.hasClient('Alice')).toBe(true);
        expect(readSessionConfig(f.sent[1] ?? new Uint8Array())).toMatchObject({
            plan: 3,
            generationDistance: 0,
            sync: false,
            syncDistance: 0,
        });
        f.sent.length = 0;
        f.sessions.receive(f.peer, f.request(5));
        f.sessions.receive(f.peer, f.request(6, 'world', 0, 0));
        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([6, 6]);
        expect(rejection(f.sent[0])).toEqual({ tracker: 5, kind: 2, reason: 'LOD requests disabled by server policy' });
        expect(f.reads()).toBe(0);
        expect(f.cache.has('world:0:0')).toBe(false);
        expect(f.log.of('warn')).toHaveLength(0);
    });

    it('applies a runtime policy within one tick, drops queued work and restores the world on clear', () => {
        const f = fixture();
        f.settings.cached_packets_per_tick = 0;
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.sessions.receive(f.peer, f.request(1));
        f.sessions.tick(f.peers);
        expect(f.sessions.status()).toContain('1 response(s)');
        f.sent.length = 0;

        f.policies.runtime.setWorld('Pockets', { world: 'world' }, { enabled: false }, 60);
        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([6, 4]);
        expect(rejection(f.sent[0]).tracker).toBe(1);
        expect(f.sessions.status()).not.toContain('1 response(s)');
        expect(configs(f.sent)[0]).toMatchObject({ plan: 3, sync: false, generationDistance: 0 });
        expect(f.sessions.status()).toContain('0 pending');

        f.sent.length = 0;
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([]);

        f.policies.runtime.clearWorld('Pockets', { world: 'world' });
        f.sessions.tick(f.peers);
        expect(configs(f.sent)).toEqual([expect.objectContaining({ plan: 2, generationDistance: 128, sync: true })]);
    });

    it("caps a player's session without raising the client's own smaller limits", () => {
        const f = fixture();
        f.sessions.receive(f.peer, clientConfig({ generationDistance: 64, syncDistance: 64 }));
        f.sent.length = 0;

        f.policies.runtime.setPlayer('Cutscenes', 'Alice', { render_distance: 100 }, 60);
        f.sessions.tick(f.peers);
        expect(configs(f.sent)).toEqual([expect.objectContaining({ generationDistance: 64, syncDistance: 64 })]);

        f.sent.length = 0;
        f.policies.runtime.setPlayer('Cutscenes', 'Alice', { render_distance: 16 }, 60);
        f.sessions.tick(f.peers);
        expect(configs(f.sent)).toEqual([expect.objectContaining({ generationDistance: 16, syncDistance: 16 })]);
        f.sessions.receive(f.peer, f.request(9, 'world', 20));
        expect(f.ids()).toContain(6);
    });

    it('switches to the policy of each world the player enters and back', () => {
        const f = fixture(undefined, undefined, '[world_policies.arenas]\nworld = "arena_*"\nrender_distance = 16\n');
        f.peer.level = 'arena_1';
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([2, 4]);
        expect(configs(f.sent)[0]).toMatchObject({ generationDistance: 16, syncDistance: 16 });

        f.sent.length = 0;
        f.peer.level = 'world';
        f.sessions.tick(f.peers);
        expect(f.ids()).toEqual([2, 4]);
        expect(configs(f.sent)[0]).toMatchObject({ generationDistance: 128, syncDistance: 128 });
    });

    it('serves sync requests but rejects generation requests when generation is off', () => {
        const f = fixture(undefined, undefined, '[world_policies.main]\nworld = "world"\ngeneration = false\n');
        init(f);
        expect(configs(f.sent)[0]).toMatchObject({ plan: 3, sync: true, syncDistance: 128 });
        f.cache.put('world:0:0', { updated: 1000, data: new Uint8Array(64).fill(1) });
        f.sent.length = 0;

        f.sessions.receive(f.peer, f.request(1));
        f.sessions.receive(f.peer, f.request(2, 'world', 0, 0));
        f.sessions.tick(f.peers);

        expect(f.ids()).toEqual([6, 10, 8]);
    });

    it('sends nothing to players without a DH session', () => {
        const f = fixture();
        const sent: Uint8Array[] = [];
        const bob: Peer = { ...f.peer, name: 'Bob', send: (bytes) => sent.push(bytes) };
        const withPeer = (name: string, use: (peer: Peer) => void) => {
            const peer = name === 'Alice' ? f.peer : name === 'Bob' ? bob : undefined;
            if (!peer) return false;
            use(peer);
            return true;
        };

        f.policies.runtime.setPlayer('Cutscenes', 'Bob', { enabled: false }, 60);
        f.policies.runtime.setWorld('Pockets', {}, { render_distance: 32 }, 60);
        f.sessions.tick({ withPeer, withTerrain: withPeer });

        expect(sent).toEqual([]);
        expect(f.sessions.playerInfo('Bob')).toMatchObject({ dh: { detected: false, session: false }, resolved: null });
        expect(f.sessions.playerInfo('Alice')).toMatchObject({
            dh: { detected: true, protocol: 16, session: true },
            resolved: { policy: { render_distance: 32 } },
        });
    });
});

/** Trackers of the final LOD responses in sent packets, in send order. */
function answered(sent: Uint8Array[]): number[] {
    return sent.flatMap((bytes) => {
        const input = new Reader(bytes);
        input.short();
        return input.short() === 8 ? [input.int()] : [];
    });
}

function readFragment(bytes: Uint8Array): { buffer: number; data: Uint8Array; first: boolean } {
    const input = new Reader(bytes);
    input.short();
    if (input.short() !== 10) throw new Error('Expected a DH LOD fragment');
    const buffer = input.int();
    const length = input.int();
    const data = input.bytes(length);
    const first = input.bool();
    input.end();
    return { buffer, data, first };
}

function concat(chunks: Uint8Array[]): Uint8Array {
    const result = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.length;
    }
    return result;
}

import { defaultValues } from '@pumpkin-plugins/config';
import { TerrainCapture } from '@pumpkin-plugins/terrain';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    lookup: vi.fn(() => ({ name: 'minecraft:stone', properties: [] as [string, string][] })),
    text: vi.fn((value: string) => ({ value, [Symbol.dispose]: vi.fn() })),
}));
vi.mock('pumpkin:plugin/world@0.2.0', () => ({ blockStateToInfo: state.lookup }));
vi.mock('pumpkin:plugin/text@0.2.0', () => ({ TextComponent: { text: state.text } }));

import type { Player } from 'pumpkin:plugin/player@0.2.0';
import type { Server } from 'pumpkin:plugin/server@0.2.0';
import { type Settings, schema } from '../config/schema.ts';
import { serverPeers, withPlayer } from './peers.ts';

describe('Pumpkin terrain adapter', () => {
    it('rejects world names outside the DH level-key grammar without rewriting them', () => {
        const values = defaultValues(schema),
            settings = { ...values.support, worlds: values.worlds };
        const java = { [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world.1',
            getDimension: () => 'minecraft:overworld',
            [Symbol.dispose]: vi.fn(),
        };
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getPosition: () => [0, 64, 0],
        };

        expect(() => withPlayer(player as unknown as Player, settings, () => {})).toThrow('valid DH level key');
        expect(world[Symbol.dispose]).toHaveBeenCalledOnce();
        expect(java[Symbol.dispose]).toHaveBeenCalledOnce();
    });

    it('reads negative coordinates through world accessors and releases world handles', () => {
        const values = defaultValues(schema),
            settings = { ...values.support, worlds: values.worlds };
        state.lookup.mockReturnValueOnce({
            name: 'minecraft:oak_log',
            properties: [
                ['waterlogged', 'false'],
                ['axis', 'y'],
            ],
        });
        const chunk = {
            getBlockStateId: vi.fn(() => {
                throw new Error('Chunk unloaded');
            }),
            getBiome: vi.fn(() => {
                throw new Error('Chunk unloaded');
            }),
            getTopBlockY: vi.fn(() => {
                throw new Error('Chunk unloaded');
            }),
            getSkyLight: vi.fn(() => {
                throw new Error('Chunk unloaded');
            }),
            getBlockLight: vi.fn(() => {
                throw new Error('Chunk unloaded');
            }),
            [Symbol.dispose]: vi.fn(),
        };
        const border = { getCenterX: () => 0.5, getCenterZ: () => 0, getSize: () => 10, [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world',
            getDimension: () => 'minecraft:overworld',
            getMinY: () => -64,
            getHeight: () => 384,
            getWorldBorder: () => border,
            getBlockStateId: vi.fn(() => 1),
            getBiome: vi.fn(() => 'old-growth-pine-taiga'),
            getTopBlockY: vi.fn(() => 80),
            getSkyLight: vi.fn(() => 15),
            getBlockLight: vi.fn(() => 0),
            getChunk: vi.fn(() => chunk),
            [Symbol.dispose]: vi.fn(),
        };
        const java = { sendCustomPayload: vi.fn(), [Symbol.dispose]: vi.fn() };
        const sendSystemMessage = vi.fn();
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getName: () => 'Alice',
            getPosition: () => [0, 64, 0],
            sendSystemMessage,
        };
        expect(() =>
            withPlayer(player as unknown as Player, settings, (peer) => {
                expect(peer.borderBounds).toEqual({ minX: -4.5, maxX: 5.5, minZ: -5, maxZ: 5 });
                expect(peer.insideBorder(5, 0)).toBe(true);
                expect(peer.insideBorder(6, 0)).toBe(false);
                expect(peer.insideBorder(-5, 0)).toBe(true);
                expect(peer.insideBorder(-6, 0)).toBe(false);
                peer.report('Forced LOD capture 10%.');
                const component = state.text.mock.results[0]?.value;
                expect(sendSystemMessage).toHaveBeenCalledWith(component, false);
                expect(component?.[Symbol.dispose]).toHaveBeenCalledOnce();
                expect(peer.terrain.sample(-1, 64, -17).material).toBe(
                    'minecraft:old_growth_pine_taiga_DH-BSW_minecraft:oak_log_STATE_{axis:y}{waterlogged:false}',
                );
                expect(peer.terrain.sample(-1, 63, -17).material).toBe(
                    'minecraft:old_growth_pine_taiga_DH-BSW_minecraft:oak_log_STATE_{axis:y}{waterlogged:false}',
                );
                expect(world.getBlockStateId).toHaveBeenCalledWith({ x: -1, y: 64, z: -17 });
                expect(world.getBiome).toHaveBeenCalledWith({ x: -1, y: 80, z: -17 });
                expect(world.getSkyLight).toHaveBeenCalledWith({ x: -1, y: 65, z: -17 });
                expect(world.getBlockLight).toHaveBeenCalledWith({ x: -1, y: 65, z: -17 });
                expect(peer.terrain.top?.(-1, -17)).toBe(80);
                expect(world.getTopBlockY).toHaveBeenCalledOnce();
                expect(world.getChunk).not.toHaveBeenCalled();
                expect(chunk.getBlockStateId).not.toHaveBeenCalled();
                expect(chunk.getBiome).not.toHaveBeenCalled();
                expect(chunk.getSkyLight).not.toHaveBeenCalled();
                expect(chunk.getBlockLight).not.toHaveBeenCalled();
                expect(chunk.getTopBlockY).not.toHaveBeenCalled();
                throw new Error('callback failure');
            }),
        ).toThrow('callback failure');
        for (const handle of [border, world, java]) expect(handle[Symbol.dispose]).toHaveBeenCalledOnce();
    });
    it('uses the biome at each sampled height when 3D biome sampling is enabled', () => {
        const values = defaultValues(schema),
            settings = {
                ...values.support,
                worlds: { world: { sample_biomes_3d: true } },
            } as unknown as Settings;
        state.lookup
            .mockReturnValueOnce({ name: 'minecraft:oak_log', properties: [] })
            .mockReturnValueOnce({ name: 'minecraft:oak_log', properties: [] });
        const getBiome = vi.fn(({ y }: { y: number }) => (y < 64 ? 'lush-caves' : 'plains'));
        const getSkyLight = vi.fn(() => 15);
        const border = { getCenterX: () => 0, getCenterZ: () => 0, getSize: () => 100, [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world',
            getDimension: () => 'minecraft:overworld',
            getMinY: () => 0,
            getHeight: () => 384,
            getWorldBorder: () => border,
            getBlockStateId: () => 1,
            getBiome,
            getTopBlockY: () => 80,
            getSkyLight,
            getBlockLight: () => 0,
            [Symbol.dispose]: vi.fn(),
        };
        const java = { [Symbol.dispose]: vi.fn() };
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getName: () => 'Alice',
            getPosition: () => [0, 64, 0],
        };

        withPlayer(player as unknown as Player, settings, (peer) => {
            expect(peer.terrain.sample(0, 64, 0).material).toBe('minecraft:plains_DH-BSW_minecraft:oak_log');
            expect(peer.terrain.sample(0, 63, 0).material).toBe('minecraft:lush_caves_DH-BSW_minecraft:oak_log');
        });

        expect(getBiome).toHaveBeenNthCalledWith(1, { x: 0, y: 64, z: 0 });
        expect(getBiome).toHaveBeenNthCalledWith(2, { x: 0, y: 63, z: 0 });
        expect(getSkyLight).toHaveBeenCalledTimes(2);
        for (const handle of [border, world, java]) expect(handle[Symbol.dispose]).toHaveBeenCalledOnce();
    });
    it('reads position-specific lighting when the same block and biome recur at different heights', () => {
        const values = defaultValues(schema),
            settings = { ...values.support, worlds: values.worlds };
        state.lookup
            .mockReturnValueOnce({ name: 'minecraft:stone', properties: [] })
            .mockReturnValueOnce({ name: 'minecraft:stone', properties: [] });
        const getSkyLight = vi.fn(({ y }: { y: number }) => (y === 65 ? 15 : 4));
        const getBlockLight = vi.fn(({ y }: { y: number }) => (y === 65 ? 0 : 9));
        const border = { getCenterX: () => 0, getCenterZ: () => 0, getSize: () => 100, [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world',
            getDimension: () => 'minecraft:overworld',
            getMinY: () => 0,
            getHeight: () => 384,
            getWorldBorder: () => border,
            getBlockStateId: () => 1,
            getBiome: () => 'plains',
            getTopBlockY: () => 80,
            getSkyLight,
            getBlockLight,
            [Symbol.dispose]: vi.fn(),
        };
        const java = { [Symbol.dispose]: vi.fn() };
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getName: () => 'Alice',
            getPosition: () => [0, 64, 0],
        };

        withPlayer(player as unknown as Player, settings, (peer) => {
            expect(peer.terrain.sample(0, 64, 0)).toMatchObject({ skyLight: 15, blockLight: 0 });
            expect(peer.terrain.sample(0, 63, 0)).toMatchObject({ skyLight: 4, blockLight: 9 });
        });

        expect(getSkyLight).toHaveBeenNthCalledWith(1, { x: 0, y: 65, z: 0 });
        expect(getSkyLight).toHaveBeenNthCalledWith(2, { x: 0, y: 64, z: 0 });
        expect(getBlockLight).toHaveBeenCalledTimes(2);
        for (const handle of [border, world, java]) expect(handle[Symbol.dispose]).toHaveBeenCalledOnce();
    });
    it('reuses one heightmap value per column and refreshes it when the column changes', () => {
        const values = defaultValues(schema),
            settings = { ...values.support, worlds: values.worlds };
        const getTopBlockY = vi.fn().mockReturnValueOnce(80).mockReturnValueOnce(90);
        const border = { getCenterX: () => 0, getCenterZ: () => 0, getSize: () => 100, [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world',
            getDimension: () => 'minecraft:overworld',
            getMinY: () => 0,
            getHeight: () => 384,
            getWorldBorder: () => border,
            getBlockStateId: () => 1,
            getBiome: () => 'plains',
            getTopBlockY,
            getSkyLight: () => 15,
            getBlockLight: () => 0,
            [Symbol.dispose]: vi.fn(),
        };
        const java = { [Symbol.dispose]: vi.fn() };
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getName: () => 'Alice',
            getPosition: () => [0, 64, 0],
        };

        withPlayer(player as unknown as Player, settings, (peer) => {
            peer.terrain.sample(0, 100, 0);
            expect(peer.terrain.top?.(0, 0)).toBe(80);
            peer.terrain.sample(1, 100, 0);
            expect(peer.terrain.top?.(1, 0)).toBe(90);
        });

        expect(getTopBlockY).toHaveBeenNthCalledWith(1, 0, 0);
        expect(getTopBlockY).toHaveBeenNthCalledWith(2, 1, 0);
        expect(getTopBlockY).toHaveBeenCalledTimes(2);
        for (const handle of [border, world, java]) expect(handle[Symbol.dispose]).toHaveBeenCalledOnce();
    });
    it('collapses empty air above the heightmap using the shared per-column lookup', () => {
        const values = defaultValues(schema),
            settings = {
                ...values.support,
                worlds: { world: { height: 20, sample_biomes_3d: false } },
            } as unknown as Settings;
        state.lookup
            .mockReturnValueOnce({ name: 'minecraft:air', properties: [] })
            .mockReturnValueOnce({ name: 'minecraft:stone', properties: [] });
        const getTopBlockY = vi.fn(() => -8);
        const border = { getCenterX: () => 0, getCenterZ: () => 0, getSize: () => 100, [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world',
            getDimension: () => 'minecraft:overworld',
            getMinY: () => -10,
            getHeight: () => 384,
            getWorldBorder: () => border,
            getBlockStateId: (_pos: { y: number }) => (_pos.y > -8 ? 0 : 1),
            getBiome: () => 'plains',
            getTopBlockY,
            getSkyLight: () => 15,
            getBlockLight: () => 0,
            [Symbol.dispose]: vi.fn(),
        };
        const java = { [Symbol.dispose]: vi.fn() };
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getName: () => 'Alice',
            getPosition: () => [0, 64, 0],
        };
        let captured: ReturnType<TerrainCapture['result']> | undefined;

        withPlayer(player as unknown as Player, settings, (peer) => {
            const capture = new TerrainCapture(
                { originX: 0, originZ: 0, width: 1, depth: 1, minY: -10, height: 20 },
                { isEmpty: (material) => material.endsWith('_DH-BSW_minecraft:air') },
            );
            expect(capture.step(peer.terrain, 20)).toBe(true);
            captured = capture.result();
        });

        expect(getTopBlockY).toHaveBeenCalledOnce();
        expect(captured?.columns[0]).toEqual([
            { materialId: 0, startY: 3, height: 17, skyLight: 15, blockLight: 0 },
            { materialId: 1, startY: 0, height: 3, skyLight: 15, blockLight: 0 },
        ]);
        for (const handle of [border, world, java]) expect(handle[Symbol.dispose]).toHaveBeenCalledOnce();
    });
    it('checks all chunks before block reads and releases acquired chunks when the last one is missing', () => {
        const values = defaultValues(schema);
        const chunks = Array.from({ length: 15 }, () => ({ [Symbol.dispose]: vi.fn() }));
        const getChunk = vi.fn(() => chunks[getChunk.mock.calls.length - 1]);
        const border = { getCenterX: () => 0, getCenterZ: () => 0, getSize: () => 60000000, [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world',
            getDimension: () => 'minecraft:overworld',
            getMinY: () => -64,
            getHeight: () => 384,
            getWorldBorder: () => border,
            getChunk,
            [Symbol.dispose]: vi.fn(),
        };
        const java = { [Symbol.dispose]: vi.fn() };
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getName: () => 'Alice',
            getPosition: () => [0, 64, 0],
        };
        expect(
            withPlayer(player as unknown as Player, { ...values.support, worlds: values.worlds }, (peer) => {
                expect(
                    peer.terrain.prepare?.({
                        originX: -64,
                        originZ: -128,
                        width: 64,
                        depth: 64,
                        minY: -64,
                        height: 384,
                    }),
                ).toMatchObject({
                    status: 'unavailable',
                    reason: expect.stringContaining('Chunk -1, -5 is not loaded'),
                });
            }),
        ).toBe(true);
        expect(getChunk).toHaveBeenCalledTimes(16);
        expect(getChunk).toHaveBeenNthCalledWith(1, -4, -8);
        for (const handle of [...chunks, border, world, java]) expect(handle[Symbol.dispose]).toHaveBeenCalledOnce();
    });

    it.each([
        [0, 0, 0],
        [7, 1, 3],
        [15, 3, 3],
    ])('rejects a null host chunk at lookup %i without sampling or leaking handles', (missingAt, chunkX, chunkZ) => {
        const values = defaultValues(schema),
            settings = { ...values.support, worlds: values.worlds };
        const chunks = Array.from({ length: 16 }, () => ({ [Symbol.dispose]: vi.fn() }));
        let lookup = 0;
        const getChunk = vi.fn(() => {
            const index = lookup++;
            const chunk = chunks[index];
            if (index === missingAt) return null;
            if (!chunk) throw new Error(`Chunk lookup ${index} was outside the test fixture`);
            return chunk;
        });
        const getBlockStateId = vi.fn(() => 0);
        const border = {
            getCenterX: () => 0,
            getCenterZ: () => 0,
            getSize: () => 60_000_000,
            [Symbol.dispose]: vi.fn(),
        };
        const world = {
            getName: () => 'world',
            getDimension: () => 'minecraft:overworld',
            getMinY: () => -64,
            getHeight: () => 384,
            getWorldBorder: () => border,
            getChunk,
            getBlockStateId,
            [Symbol.dispose]: vi.fn(),
        };
        const java = { [Symbol.dispose]: vi.fn() };
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getName: () => 'Alice',
            getPosition: () => [0, 64, 0],
        };

        withPlayer(player as unknown as Player, settings, (peer) => {
            expect(
                peer.terrain.prepare?.({
                    originX: 0,
                    originZ: 0,
                    width: 64,
                    depth: 64,
                    minY: -64,
                    height: 384,
                }),
            ).toMatchObject({
                status: 'unavailable',
                reason: expect.stringContaining(`Chunk ${chunkX}, ${chunkZ} is not loaded`),
            });
        });

        expect(getChunk).toHaveBeenCalledTimes(missingAt + 1);
        expect(getBlockStateId).not.toHaveBeenCalled();
        for (const chunk of chunks.slice(0, missingAt)) expect(chunk[Symbol.dispose]).toHaveBeenCalledOnce();
        for (const chunk of chunks.slice(missingAt)) expect(chunk[Symbol.dispose]).not.toHaveBeenCalled();
        for (const handle of [border, world, java]) expect(handle[Symbol.dispose]).toHaveBeenCalledOnce();
    });

    it('treats chunk lookup errors as unavailable terrain during shutdown', () => {
        const values = defaultValues(schema),
            settings = { ...values.support, worlds: values.worlds };
        const border = { getCenterX: () => 0, getCenterZ: () => 0, getSize: () => 100, [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world',
            getDimension: () => 'minecraft:overworld',
            getMinY: () => 0,
            getHeight: () => 384,
            getWorldBorder: () => border,
            getChunk: vi.fn(() => {
                throw new Error('server stopped');
            }),
            [Symbol.dispose]: vi.fn(),
        };
        const java = { [Symbol.dispose]: vi.fn() };
        const player = {
            asJava: () => java,
            getWorld: () => world,
            getName: () => 'Alice',
            getPosition: () => [0, 64, 0],
        };

        withPlayer(player as unknown as Player, settings, (peer) => {
            expect(
                peer.terrain.prepare?.({
                    originX: 0,
                    originZ: 0,
                    width: 1,
                    depth: 1,
                    minY: 0,
                    height: 384,
                }),
            ).toMatchObject({
                status: 'unavailable',
                reason: expect.stringContaining('Chunk 0, 0 could not be checked: Error: server stopped'),
            });
        });

        expect(world.getChunk).toHaveBeenCalledOnce();
        for (const handle of [border, world, java]) expect(handle[Symbol.dispose]).toHaveBeenCalledOnce();
    });

    it('releases the Java handle when acquiring the world fails', () => {
        const values = defaultValues(schema);
        const java = { [Symbol.dispose]: vi.fn() };
        expect(() =>
            withPlayer(
                {
                    asJava: () => java,
                    getWorld: () => {
                        throw new Error('world unavailable');
                    },
                } as unknown as Player,
                { ...values.support, worlds: values.worlds },
                () => {},
            ),
        ).toThrow('world unavailable');
        expect(java[Symbol.dispose]).toHaveBeenCalledOnce();
    });
    it('ignores Bedrock clients without acquiring terrain handles', () => {
        const values = defaultValues(schema),
            getWorld = vi.fn();
        expect(
            withPlayer(
                { asJava: () => undefined, getWorld } as unknown as Player,
                { ...values.support, worlds: values.worlds },
                () => {
                    throw new Error('called');
                },
            ),
        ).toBe(false);
        expect(getWorld).not.toHaveBeenCalled();
    });
});

describe('server player lookup', () => {
    const values = defaultValues(schema),
        settings = { ...values.support, worlds: values.worlds };

    it('returns false when a player disconnected before lookup', () => {
        const getPlayerByName = vi.fn(() => undefined);
        const peers = serverPeers({ getPlayerByName } as unknown as Server, settings);

        expect(peers.withPeer('Alice', () => {})).toBe(false);
        expect(getPlayerByName).toHaveBeenCalledWith('Alice');
    });

    it('gives Bedrock players terrain access at the custom dimension height without a DH channel', () => {
        const border = { getCenterX: () => 0, getCenterZ: () => 0, getSize: () => 100, [Symbol.dispose]: vi.fn() };
        const world = {
            getName: () => 'world',
            getDimension: () => 'example:custom',
            getMinY: () => -64,
            getHeight: () => 512,
            getWorldBorder: () => border,
            [Symbol.dispose]: vi.fn(),
        };
        const player = {
            asJava: () => undefined,
            getWorld: () => world,
            getName: () => 'Steve',
            getPosition: () => [8, 64, -8],
            [Symbol.dispose]: vi.fn(),
        };
        const peers = serverPeers({ getPlayerByName: () => player } as unknown as Server, settings);
        const seen: string[] = [];

        expect(peers.withPeer('Steve', () => seen.push('session'))).toBe(false);
        expect(
            peers.withTerrain('Steve', (peer) => seen.push(`${peer.name} in ${peer.level}, ${peer.terrain.height}`)),
        ).toBe(true);
        expect(seen).toEqual(['Steve in world, 512']);
        peers[Symbol.dispose]();
        expect(world[Symbol.dispose]).toHaveBeenCalledTimes(1);
    });

    it('passes terrain access failures to the caller and releases player handles', () => {
        const java = { [Symbol.dispose]: vi.fn() };
        const player = {
            asJava: () => java,
            getWorld: () => {
                throw new Error('world unavailable');
            },
            [Symbol.dispose]: vi.fn(),
        };
        const peers = serverPeers({ getPlayerByName: () => player } as unknown as Server, settings);

        expect(() => peers.withPeer('Alice', () => {})).toThrow('world unavailable');
        peers[Symbol.dispose]();
        expect(java[Symbol.dispose]).toHaveBeenCalledOnce();
        expect(player[Symbol.dispose]).toHaveBeenCalledOnce();
    });
});

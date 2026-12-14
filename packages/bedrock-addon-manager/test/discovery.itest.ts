import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { makeMcpack, manifestJson, noise, SAMPLE_UUID } from './fixtures.ts';
import { pluginServers, portConfig } from './running.ts';

const start = pluginServers();

const bigPack = makeMcpack(manifestJson(), { files: { 'textures/big.bin': noise(2 * 1024 * 1024, 3) } });
const manifest = (uuid: string, modules: string[]) => strToU8(JSON.stringify(manifestJson({ uuid, modules })));

describe('pack discovery', () => {
    it('finds packs on start and the ones added later only on /baddon reload', async () => {
        const r = await start({ name: 'discover', config: (port) => portConfig(port) });
        await r.server.waitForLog(/No packs in packs\//);

        r.put('packs/late.mcpack', bigPack);
        const before = r.server.lines.length;
        r.server.command('baddon list');
        await r.server.waitForLog(/No Bedrock packs are listed/, 10_000, before);

        const from = r.server.lines.length;
        r.server.command('baddon reload');
        await r.server.waitForLog(/Found 1 Bedrock pack: late\.mcpack/, 15_000, from);
        await r.server.waitForLog(/run \/baddon export on the server console/, 15_000, from);

        const res = await fetch(r.url('/packs/late.mcpack'));
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(bigPack);
    });

    it('warns about a broken pack and lists the good ones', async () => {
        // A high-bit local header offset must not turn into zero in the compiled plugin.
        const offsetPack = makeMcpack();
        const zip = new DataView(offsetPack.buffer, offsetPack.byteOffset, offsetPack.byteLength);
        const directory = zip.getUint32(offsetPack.length - 22 + 16, true);
        zip.setUint32(directory + 42, 0x80000000, true);
        const r = await start({
            name: 'broken',
            config: (port) => portConfig(port),
            files: {
                'packs/good.mcpack': makeMcpack(),
                'packs/bad.mcpack': 'not a zip',
                'packs/offset.mcpack': offsetPack,
            },
        });
        await r.server.waitForLog(/Found 1 Bedrock pack: good\.mcpack/);
        await r.server.waitForLog(/bad\.mcpack: not a valid zip archive/);
        expect(r.server.logs()).toContain('offset.mcpack: not a valid zip archive');
    });

    it('lists packs that share a UUID only once', async () => {
        const r = await start({
            name: 'duplicates',
            config: (port) => portConfig(port),
            files: { 'packs/a.mcpack': makeMcpack(), 'packs/b.mcpack': makeMcpack() },
        });
        await r.server.waitForLog(/b\.mcpack has the same UUID as a\.mcpack; skipping it/);
        await r.server.waitForLog(/Found 1 Bedrock pack/);
    });

    it('serves the resource pack of a .mcaddon and leaves out its behavior pack', async () => {
        const addon = zipSync({
            'RP/manifest.json': manifest(SAMPLE_UUID, ['resources']),
            'RP/textures/a.png': noise(4000, 5),
            'BP/manifest.json': manifest('33333333-3333-4333-8333-333333333333', ['data']),
        });
        const r = await start({
            name: 'mcaddon',
            config: (port) => portConfig(port),
            files: { 'packs/Cool Addon.mcaddon': addon },
        });
        await r.server.waitForLog(/Found 1 Bedrock pack: Cool Addon\.mcpack/);
        await r.server.waitForLog(/Cool Addon\.mcaddon: left out BP \(data, not a resource pack\)/);
        await r.server.waitForLog(/run \/baddon export on the server console/);

        const res = await fetch(r.url('/packs/Cool%20Addon.mcpack'));
        expect(res.status).toBe(200);
        const body = new Uint8Array(await res.arrayBuffer());
        expect(String.fromCharCode(...body.slice(0, 2))).toBe('PK');
        expect(r.server.errors()).toEqual([]);
    });
});

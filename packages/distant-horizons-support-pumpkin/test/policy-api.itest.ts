import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { builtPluginPath, type PumpkinInstance, startPumpkin } from '@pumpkin-plugins/test-harness';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { info } from '../src/info.ts';

// Build fixtures through the builder's published CLI, as a standalone plugin would.
const buildCli = createRequire(import.meta.url).resolve('@pumpkin-plugins/build/dist/cli.js');
const buildPlugin = (cwd: string) => promisify(execFile)(process.execPath, [buildCli, '--no-update-notifier'], { cwd });

describe('Distant Horizons LOD policy API', () => {
    let server: PumpkinInstance | undefined;
    let report: Record<string, unknown>;

    beforeAll(async () => {
        const fixtureDir = join(process.cwd(), 'test/fixtures/policy-consumer');
        await buildPlugin(fixtureDir);
        server = await startPumpkin({
            name: 'dhs-policy-api',
            plugins: [builtPluginPath(process.cwd()), join(fixtureDir, 'dhs-policy-consumer-fixture.wasm')],
        });
        await server.waitForLog(new RegExp(`Loaded ${info.name}`));
        const line = await server.waitForLog(/DistantHorizonsPolicyFixture: \{/, 15_000);
        report = JSON.parse(line.slice(line.indexOf('{')));
    }, 180_000);

    afterAll(async () => {
        await server?.stop();
        if (server) expect(server.errors()).toEqual([]);
    });

    it('answers another plugin over Pumpkin IPC and applies its world policy until it is cleared', () => {
        expect(report).toMatchObject({
            hello: { plugin: info.name, protocols: [1], dh: { protocol: 16 }, api: { enabled: true, allowed: true } },
            expires: 30,
            disabled: { serving: false, sources: { render_distance: 'world' } },
            renewed: 1,
            listed: { worlds: [{ world: 'world', dimension: '*', policy: { render_distance: 0 } }], players: [] },
            player: { dh: { detected: false, session: false }, resolved: null },
            cleared: 1,
            restored: { serving: true, policy: { render_distance: 128 } },
        });
        expect(server?.logs()).toMatch(/DistantHorizonsPolicyFixture.*set its first LOD policy/);
    });
});

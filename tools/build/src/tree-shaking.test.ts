import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

import { execFileSync } from 'node:child_process';
import { bundlePlugin } from './bundle.ts';

const dirs: string[] = [];
const componentize = vi.mocked(execFileSync);

afterEach(() => {
    vi.clearAllMocks();
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function quickJsBundle(dir: string): Promise<string> {
    let source = '';
    componentize.mockImplementation((_file, args) => {
        const bundle = args?.[args.indexOf('--js') + 1];
        const component = args?.[args.indexOf('--output') + 1];
        if (!bundle || !component) throw new Error('missing componentizer paths');
        source = fs.readFileSync(bundle, 'utf8');
        fs.writeFileSync(component, 'component');
        return Buffer.alloc(0);
    });
    await bundlePlugin({
        entry: path.join(dir, 'plugin.ts'),
        output: path.join(dir, 'plugin.wasm'),
        witDir: dir,
        version: '1.0.0',
        engine: 'quickjs',
    });
    return source;
}

describe('production tree shaking', () => {
    it('removes unused exports and development-only branches from plugin bundles', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-tree-shaking-'));
        dirs.push(dir);
        const entry = path.join(dir, 'plugin.ts');
        const dependency = path.join(dir, 'dependency.ts');
        fs.writeFileSync(
            dependency,
            "export const usedValue = 'PUMPKIN_USED_SENTINEL';\nexport const unusedValue = 'PUMPKIN_UNUSED_SENTINEL';\n",
        );
        fs.writeFileSync(
            entry,
            "import { usedValue } from './dependency.ts';\nif (process.env.NODE_ENV !== 'production') throw new Error('PUMPKIN_DEV_ONLY_SENTINEL');\nexport const value = usedValue;\n",
        );

        const bundledSource = await quickJsBundle(dir);

        expect(bundledSource).toContain('PUMPKIN_USED_SENTINEL');
        expect(bundledSource).not.toContain('PUMPKIN_UNUSED_SENTINEL');
        expect(bundledSource).not.toContain('PUMPKIN_DEV_ONLY_SENTINEL');
    });
});

describe('QuickJS exports', () => {
    it.each([false, true])('returns promises only for async exports with declared WASI = %s', async (wasi) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-quickjs-'));
        dirs.push(dir);
        const entry = path.join(dir, 'plugin.ts');
        fs.writeFileSync(
            path.join(dir, 'plugin.wit'),
            `world plugin {
                ${wasi ? 'import wasi:filesystem/preopens@0.2.3;' : ''}
                export init-plugin: func() -> u32;
                export handle-task: async func(id: u32) -> u32;
            }`,
        );
        fs.writeFileSync(entry, 'export const initPlugin = () => 1; export const handleTask = (id: number) => id + 1;');
        const source = await quickJsBundle(dir);
        const plugin = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
        expect(plugin.initPlugin()).toBe(1);
        await expect(plugin.handleTask(6)).resolves.toBe(7);
        expect(componentize.mock.calls[0]?.[1]?.includes('--stub-wasi')).toBe(!wasi);
    });
});

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { generateWitOutputs, writeWitGeneration } from '../wit/generation.ts';
import type { ComponentWitAnalysis } from './analyze.ts';

/** Paths to generated WIT bindings and the component runtime source. */
export interface ComponentGeneratedFiles {
    /** Compiled component type object produced by wit-bindgen. */
    componentType: string;
    /** Directory containing the generated C bindings and component type object. */
    directory: string;
    /** Generated C implementation for the plugin's WIT world. */
    pluginC: string;
    /** Generated header included by the native bindings. */
    pluginHeader: string;
    /** Generated C++ runtime shim source. */
    runtimeSource: string;
    /** Optional WASI 0.3 bridge for the JavaScript WASI 0.2 facade. */
    wasiBridge?: { http: boolean; sockets: boolean; sources: string[] };
}

/** Inputs for generating per-plugin native bindings from resolved WIT analysis. */
export interface ComponentGenerationInput {
    /** Resolved API and WASI analysis used to generate native adapters. */
    analysis: ComponentWitAnalysis;
    /** Path to the pinned wit-bindgen executable. */
    bindgenPath: string;
    /** Temporary output directory for generated bindings and runtime source. */
    outputDirectory: string;
    /** Optional command runner, primarily for tests that inspect tool invocations. */
    run?: (command: string, args: string[]) => void;
    /** C++ runtime template populated with generated adapters and dispatch. */
    templatePath: string;
    /** Prepared WIT directory passed to wit-bindgen. */
    witDirectory: string;
}

/**
 * Run wit-bindgen and emit per-plugin native adapters from the typed WIT analysis.
 *
 * @param input - WIT inputs, analysis results, output paths, and optional command runner.
 * @returns Paths to the generated files consumed by the component compiler.
 */
export function generateComponentFiles(input: ComponentGenerationInput): ComponentGeneratedFiles {
    const generatedDirectory = path.join(input.outputDirectory, 'wit');
    const pluginC = path.join(generatedDirectory, 'plugin.c');
    const pluginHeader = path.join(generatedDirectory, 'plugin.h');
    const componentType = path.join(generatedDirectory, 'plugin_component_type.o');
    const runtimeSource = path.join(input.outputDirectory, 'runtime.cpp');
    fs.mkdirSync(generatedDirectory, { recursive: true });
    const run = input.run ?? ((command, args) => execFileSync(command, args, { stdio: 'inherit' }));
    const templateDirectory = path.dirname(input.templatePath);
    const interfaces = input.analysis.analysis.wasiInterfaces;
    const imports = (name: string) => interfaces.some((specifier) => specifier.startsWith(`wasi:${name}/`));
    const http = imports('http');
    const sockets = imports('sockets');
    const filesystem = imports('filesystem');
    let witDirectory = input.witDirectory;
    if (sockets || filesystem) {
        // The IPv4 implementation shares handles between TCP and UDP. Generate both sets of C types,
        // but expose only the requested operations to the JavaScript bundle.
        witDirectory = path.join(input.outputDirectory, 'bridge-wit');
        fs.cpSync(input.witDirectory, witDirectory, { recursive: true });
        const world = path.join(witDirectory, 'plugin.wit');
        const source = fs.readFileSync(world, 'utf8');
        const missing = [
            ...(sockets
                ? ['sockets/tcp', 'sockets/tcp-create-socket', 'sockets/udp', 'sockets/udp-create-socket']
                : []),
            ...(filesystem ? ['filesystem/preopens'] : []),
        ]
            .map((name) => `import wasi:${name}@${input.analysis.analysis.resolvedWasiInterfaces[0]?.version};`)
            .filter((line) => !source.includes(line));
        fs.writeFileSync(world, source.replace(/^(\s*)export /m, `${missing.join('\n')}\n$1export `));
    }
    run(input.bindgenPath, [
        'c',
        witDirectory,
        '--sync',
        'all',
        '--world',
        'plugin',
        ...(input.analysis.analysis.wasiFeatures.length === 0
            ? []
            : ['--features', input.analysis.analysis.wasiFeatures.join(',')]),
        '--out-dir',
        generatedDirectory,
    ]);

    const sources: string[] = [];
    if (interfaces.length) {
        // Keep wit-bindgen's data layouts and cleanup helpers. Redirect its WASI function
        // definitions so all live calls must resolve to the WASI 0.3 bridge at link time.
        const source = fs.readFileSync(pluginC, 'utf8');
        fs.writeFileSync(
            pluginC,
            source.replace(/^(\w+) (wasi_\w+)\(/gm, (line, type, name) =>
                name.endsWith('_free') || name.includes('_borrow_') ? line : `${type} unused_${name}(`,
            ),
        );
        sources.push('wasi-clock.cpp');
        if (filesystem) sources.push('wasi-filesystem.cpp');
        if (sockets) sources.push('wasi-sockets.cpp');
        if (http) {
            sources.push('wasi-http.cpp');
            run(input.bindgenPath, [
                'c',
                path.join(templateDirectory, 'http'),
                '--rename',
                'wasi:http/types@0.3.0=p3_http',
                '--rename',
                'wasi:http/client@0.3.0=p3_client',
                '--rename',
                'wasi:clocks/types@0.3.0=p3_clocks',
                '--out-dir',
                generatedDirectory,
            ]);
        }
    }

    const generated = generateWitOutputs({
        analysis: input.analysis.analysis,
        apiPackage: input.analysis.apiPackage,
        wasiInterfaces: input.analysis.analysis.resolvedWasiInterfaces,
        pluginHeader: fs.readFileSync(pluginHeader, 'utf8'),
        runtimeTemplate: fs.readFileSync(input.templatePath, 'utf8'),
    });
    writeWitGeneration(input.outputDirectory, generated);
    return {
        directory: generatedDirectory,
        pluginC,
        pluginHeader,
        componentType,
        runtimeSource,
        ...(sources.length
            ? { wasiBridge: { http, sockets, sources: sources.map((source) => path.join(templateDirectory, source)) } }
            : {}),
    };
}

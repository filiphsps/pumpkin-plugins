import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digestWitDirectory, parsePumpkinWitPin } from '@pumpkin-plugins/pumpkin-api/wit';
import { CAPABILITIES, wasiInterfaces } from '@pumpkin-plugins/wasi-capabilities';
import { afterEach, expect, inject, it } from 'vitest';
import { readLock } from '../../build/src/wasi-wit.ts';
import { prepareWit } from '../../build/src/wit.ts';
import { PUMPKIN_RELEASE } from '../../test-harness/src/pumpkin-version.ts';
import { analyzeWitUsage } from '../src/wit/analysis.ts';
import { emitPumpkinMethodDispatch, emitWasiAdapterDispatch } from '../src/wit/emitters.ts';
import { generateWitOutputs, readGeneratedFreeFunctions } from '../src/wit/generation.ts';
import { readInterfaceDeclarationOrder, readPluginImportOrder, readWitToolsDocument } from '../src/wit/parser.ts';
import { resolvePluginApi, resolveWasiImports, resolveWitDocument } from '../src/wit/resolver.ts';
import {
    generateEsmFacade,
    generateWasiAdapterDispatch,
    generateWasiEsmFacade,
    generateWitSimpleMethodDispatch,
    planWasiAdapterDispatch,
    readWasiWitImports,
    readWitPackage,
} from './oracles/wit-api.mjs';

const directories = [];
const runtimeRoot = path.resolve(import.meta.dirname, '..');
const apiRoot = path.dirname(createRequire(import.meta.url).resolve('@pumpkin-plugins/pumpkin-api/package.json'));
const witLockFile = path.join(apiRoot, 'wit.lock.json');

afterEach(() => {
    for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

it('generates facades and native adapters for the full pinned Pumpkin and WASI WIT surface', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'static-hermes-wit-coverage-'));
    directories.push(directory);
    const apiWitDir = inject('pumpkinWitDir');
    const sourceWit = parsePumpkinWitPin(fs.readFileSync(witLockFile, 'utf8'), witLockFile);

    const lock = readLock();
    const wasiWit = inject('wasiWitDir');
    const imports = wasiInterfaces(Object.keys(CAPABILITIES));
    const witDir = prepareWit({
        apiWit: apiWitDir,
        target: path.join(directory, 'wit'),
        interfaces: imports,
        wasiWit,
        wasiFiles: Object.keys(lock.files),
    });
    const apiPackage = readWitPackage(witDir);
    const wasiPackage = readWasiWitImports(witDir);

    const apiMethods = apiPackage.interfaces.flatMap((apiInterface) => [
        ...apiInterface.functions.map((operation) => `${apiInterface.name}.${operation.name}`),
        ...apiInterface.resources.flatMap((resource) =>
            resource.functions.map((operation) => `${apiInterface.name}.${resource.name}.${operation.name}`),
        ),
    ]);
    const operationInventoryPath = path.join(runtimeRoot, 'test/fixtures/pumpkin-api-operation-inventory.json');
    const operationInventory = JSON.parse(fs.readFileSync(operationInventoryPath, 'utf8'));
    expect(operationInventory).toMatchObject({
        apiPackage: '@pumpkin-plugins/pumpkin-api',
        witPackage: `${apiPackage.packageName}@${apiPackage.version}`,
        sourceWit,
        sourceWitSha256: digestWitDirectory(apiWitDir),
        pumpkinRelease: PUMPKIN_RELEASE,
        operationCount: apiMethods.length,
    });
    const mappedOperations = operationInventory.operations.map(({ operationId }) => operationId).sort();
    expect(mappedOperations).toEqual([...apiMethods].sort());
    const wasiMethods = wasiPackage.interfaces.flatMap((apiInterface) => [
        ...apiInterface.functions.map((operation) => `${apiInterface.specifier}#${operation.name}`),
        ...apiInterface.resources.flatMap((resource) =>
            resource.functions.map((operation) => `${apiInterface.specifier}#${resource.name}.${operation.name}`),
        ),
    ]);

    // The original parser predates GameTest. Compare its supported declarations and
    // independently exercise GameTest records through wasm-tools' resolved graph below.
    const legacyMethods = apiMethods.filter((name) => !name.startsWith('gametest.'));
    const pumpkinDispatch = generateWitSimpleMethodDispatch(apiPackage, '', legacyMethods);
    const wasiPlan = planWasiAdapterDispatch(wasiPackage.interfaces, wasiPackage.interfaces, wasiMethods);
    const wasiDispatch = generateWasiAdapterDispatch(wasiPackage.interfaces, wasiPackage.interfaces, wasiMethods);

    expect(wasiPlan.map(({ operationId }) => operationId)).toEqual(wasiMethods);
    expect(count(pumpkinDispatch, /hostFunction\(runtime,/g)).toBe(legacyMethods.length);
    expect(count(wasiDispatch, /hostFunction\(runtime,/g)).toBe(wasiMethods.length);

    for (const [index, apiInterface] of apiPackage.interfaces.entries()) {
        const modulePath = path.join(directory, `pumpkin-${index}.mjs`);
        fs.writeFileSync(modulePath, generateEsmFacade(apiInterface, apiPackage.interfaces));
        await import(pathToFileURL(modulePath).href);
    }
    for (const [index, apiInterface] of wasiPackage.interfaces.entries()) {
        const modulePath = path.join(directory, `wasi-${index}.mjs`);
        fs.writeFileSync(modulePath, generateWasiEsmFacade(apiInterface));
        await import(pathToFileURL(modulePath).href);
    }

    const eventInterface = apiPackage.interfaces.find(({ name }) => name === 'event');
    const eventNames = eventInterface.enums.find(({ name }) => name === 'event-type').values;
    const eventSource = eventNames.map((name) => JSON.stringify(name)).join(';');
    const eventMethods = eventInterface.resources.find(({ name }) => name === 'event').functions;
    for (const event of eventNames) {
        expect(eventMethods.some(({ name }) => name === `get-${event}`)).toBe(true);
        expect(eventMethods.some(({ name }) => name === `set-${event}`)).toBe(true);
    }

    const wasmTools = inject('wasmTools');
    const declarationOrder = readInterfaceDeclarationOrder(witDir);
    const document = readWitToolsDocument(witDir, { executable: wasmTools });
    const resolved = resolveWitDocument(document, declarationOrder);
    const importsInOrder = readPluginImportOrder(witDir);
    const typedApi = resolvePluginApi(resolved, importsInOrder);
    const typedWasi = resolveWasiImports(resolved, undefined, importsInOrder);
    const futureMethods = ['gametest.test.idle', 'gametest.test.until'];
    const supportedMethods = apiMethods.filter((method) => !futureMethods.includes(method));
    for (const method of futureMethods) {
        expect(() => analyzeWitUsage(resolved, { apiMethods: [method], eventTypes: [] })).toThrow('unsupported WIT');
    }
    const typedAnalysis = analyzeWitUsage(resolved, {
        pluginImportOrder: importsInOrder,
        wasiImports: typedWasi.imports,
        apiMethods: supportedMethods,
    });
    const typedApiOperationCount = typedApi.interfaces.reduce(
        (total, apiInterface) =>
            total +
            apiInterface.functions.length +
            apiInterface.resources.reduce((resources, resource) => resources + resource.functions.length, 0),
        0,
    );
    expect(typedApi.interfaces).toHaveLength(apiPackage.interfaces.length);
    expect(typedApiOperationCount).toBe(apiMethods.length);
    expect(typedAnalysis.apiMethods).toEqual(supportedMethods);
    expect(typedAnalysis.apiAdapters.map(({ operationId }) => operationId).sort()).toEqual(
        [...supportedMethods].sort(),
    );
    expect(typedWasi.interfaces).toHaveLength(wasiPackage.interfaces.length);
    expect([...typedAnalysis.wasiMethods].sort()).toEqual([...wasiMethods].sort());
    expect(typedAnalysis.wasiAdapters).toHaveLength(typedAnalysis.wasiMethods.length);
    // Event payloads are now resource methods, so the variant dispatcher has no fields.
    expect(typedAnalysis.eventFields).toEqual([]);

    const selectedAdapter = typedAnalysis.wasiAdapters.find(({ parameters }) => parameters.length > 0);
    expect(selectedAdapter).toBeDefined();
    const unresolvedSourceInterfaces = typedWasi.interfaces.map((apiInterface) => {
        const replaceSourceType = (operation, resource) => {
            const operationId = `${apiInterface.specifier}#${resource ? `${resource.name}.` : ''}${operation.name}`;
            return operationId === selectedAdapter.operationId
                ? {
                      ...operation,
                      parameters: operation.parameters.map((parameter) => ({
                          ...parameter,
                          type: 'unresolved-source-type',
                      })),
                  }
                : operation;
        };
        return {
            ...apiInterface,
            functions: apiInterface.functions.map((operation) => replaceSourceType(operation)),
            resources: apiInterface.resources.map((resource) => ({
                ...resource,
                functions: resource.functions.map((operation) => replaceSourceType(operation, resource)),
            })),
        };
    });
    expect(emitWasiAdapterDispatch(unresolvedSourceInterfaces, typedAnalysis)).toBe(
        withCurrentConventions(wasiDispatch),
    );

    const selectedApiOperation = typedApi.interfaces
        .flatMap((apiInterface) => [
            ...apiInterface.functions.map((operation) => ({ apiInterface, operation })),
            ...apiInterface.resources.flatMap((resource) =>
                resource.functions.map((operation) => ({ apiInterface, operation, resource })),
            ),
        ])
        .find(({ apiInterface, operation, resource }) => {
            const operationId = `${apiInterface.name}.${resource ? `${resource.name}.` : ''}${operation.name}`;
            return typedAnalysis.apiMethods.includes(operationId) && operation.parameters.length > 0;
        });
    expect(selectedApiOperation).toBeDefined();
    const unresolvedApiTypes = {
        ...typedApi,
        interfaces: typedApi.interfaces.map((apiInterface) => {
            const replaceSourceType = (operation, resource) => {
                const operationId = `${apiInterface.name}.${resource ? `${resource.name}.` : ''}${operation.name}`;
                return operationId ===
                    `${selectedApiOperation.apiInterface.name}.${selectedApiOperation.resource ? `${selectedApiOperation.resource.name}.` : ''}${selectedApiOperation.operation.name}`
                    ? {
                          ...operation,
                          parameters: operation.parameters.map((parameter) => ({
                              ...parameter,
                              type: 'unresolved-source-type',
                          })),
                      }
                    : operation;
            };
            return {
                ...apiInterface,
                functions: apiInterface.functions.map((operation) => replaceSourceType(operation)),
                resources: apiInterface.resources.map((resource) => ({
                    ...resource,
                    functions: resource.functions.map((operation) => replaceSourceType(operation, resource)),
                })),
            };
        }),
    };
    const typedPumpkinDispatch = emitPumpkinMethodDispatch(unresolvedApiTypes, typedAnalysis);
    // The frozen oracle drops only resources that an operation returns directly. Every declared
    // resource now has a drop branch, so compare the rest with the oracle.
    expect(count(typedPumpkinDispatch, /hostFunction\(runtime,/g)).toBe(supportedMethods.length);
    const legacyDispatch = emitPumpkinMethodDispatch(unresolvedApiTypes, {
        ...typedAnalysis,
        apiAdapters: typedAnalysis.apiAdapters.filter(({ apiInterface }) => apiInterface.name !== 'gametest'),
    });
    expect(withoutWitDrops(legacyDispatch) === withCurrentConventions(withoutWitDrops(pumpkinDispatch))).toBe(true);
    for (const apiInterface of typedApi.interfaces) {
        for (const resource of apiInterface.resources) {
            expect(typedPumpkinDispatch).toContain(
                `interfaceName == ${JSON.stringify(apiInterface.name)} && resourceName == ${JSON.stringify(resource.name)}) {`,
            );
        }
    }

    expect(typedApi.interfaces.map((apiInterface) => generateEsmFacade(apiInterface, typedApi.interfaces))).toEqual(
        apiPackage.interfaces.map((apiInterface) => generateEsmFacade(apiInterface, apiPackage.interfaces)),
    );
    expect(typedWasi.interfaces.map((apiInterface) => generateWasiEsmFacade(apiInterface))).toEqual(
        wasiPackage.interfaces.map((apiInterface) => generateWasiEsmFacade(apiInterface)),
    );
    const runtimeTemplate = fs.readFileSync(
        new URL('../src/component/templates/runtime-shim.template', import.meta.url),
        'utf8',
    );
    const apiEnumSpecs = [
        ['event', 'event-type', 'PUMPKIN_PLUGIN_EVENT_EVENT_TYPE_'],
        ['event', 'event-priority', 'PUMPKIN_PLUGIN_EVENT_EVENT_PRIORITY_'],
        ['game-rules', 'game-rule', 'PUMPKIN_PLUGIN_GAME_RULES_GAME_RULE_'],
        ['common', 'named-color', 'PUMPKIN_PLUGIN_COMMON_NAMED_COLOR_'],
    ];
    const pluginHeader = `typedef struct plugin_borrow_event_t plugin_borrow_event_t;\n${apiEnumSpecs
        .flatMap(([interfaceName, enumName, prefix]) => {
            const declaration = apiPackage.interfaces
                .find((apiInterface) => apiInterface.name === interfaceName)
                .enums.find((apiEnum) => apiEnum.name === enumName);
            return declaration.values.map((value) => `#define ${prefix}${value.toUpperCase().replaceAll('-', '_')} 0`);
        })
        .join('\n')}`;
    const pluginHeaderPath = path.join(directory, 'plugin.h');
    const legacyApiEnumPath = path.join(directory, 'legacy-api-enums.generated.h');
    const eventUsagePath = path.join(directory, 'event-usage.js');
    fs.writeFileSync(pluginHeaderPath, pluginHeader);
    // Ask the frozen oracle for complete enum tables; current output retains them unconditionally.
    const priorities = apiPackage.interfaces
        .find(({ name }) => name === 'event')
        .enums.find(({ name }) => name === 'event-priority').values;
    fs.writeFileSync(eventUsagePath, `${eventSource}\n${priorities.map((value) => JSON.stringify(value)).join(';')}`);
    const typedOutput = generateWitOutputs({
        analysis: typedAnalysis,
        apiPackage: typedApi,
        wasiInterfaces: typedWasi.interfaces,
        pluginHeader,
        runtimeTemplate,
    });
    execFileSync(
        process.execPath,
        [
            path.join(runtimeRoot, 'test/oracles/generate-api-enums.mjs'),
            '--wit',
            witDir,
            '--bundle',
            eventUsagePath,
            '--header',
            pluginHeaderPath,
            '--output',
            legacyApiEnumPath,
        ],
        { stdio: 'pipe' },
    );
    expect(typedOutput.apiEnumHeader).toBe(fs.readFileSync(legacyApiEnumPath, 'utf8'));
    // Keep compatibility checks for unaffected adapter sections. Event conversion intentionally
    // diverges from the frozen oracle: callbacks receive and return complete payloads.
    const generatedFreeFunctions = readGeneratedFreeFunctions(fs.readFileSync(pluginHeaderPath, 'utf8'));
    expect(typedOutput.runtimeSource).toContain(
        emitWasiAdapterDispatch(wasiPackage.interfaces, typedAnalysis, generatedFreeFunctions),
    );
    expect(typedOutput.runtimeSource).toContain('installGeneratedWasiApiFunctions(*jsRuntime);');
    expect(typedOutput.runtimeSource.includes(typedPumpkinDispatch)).toBe(true);
    expect(typedOutput.runtimeSource.startsWith('#define PUMPKIN_RESOURCE_EVENTS')).toBe(true);
    expect(typedOutput.runtimeSource).not.toContain('<PUMPKIN_WIT_EVENT_');
}, 30_000);

function withoutWitDrops(dispatch) {
    const end = dispatch.indexOf('\n}\n');
    expect(dispatch.startsWith('void generatedWitDropResource(')).toBe(true);
    return dispatch.slice(end + 3);
}

/**
 * Applies the generator's intended changes to frozen oracle output. The oracle returns { tag: 'err' } for a
 * failed result<T>, where the generator throws through the error marker, and it tags resource states with a
 * ResourceKind, which the runtime no longer has.
 */
function withCurrentConventions(oracleDispatch) {
    return oracleDispatch
        .replaceAll(
            'errorValue.setProperty(rt, "tag", "err"); return errorValue;',
            'errorValue.setProperty(rt, "__staticHermesWitError", Value::null()); return errorValue;',
        )
        .replaceAll('ResourceState{ResourceKind::Wit, ', 'ResourceState{');
}

function count(source, expression) {
    return source.match(expression)?.length ?? 0;
}

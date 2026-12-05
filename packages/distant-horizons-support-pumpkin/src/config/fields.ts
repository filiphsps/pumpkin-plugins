import { type Field, field, str, tomlString } from '@pumpkin-plugins/config';
import { isDimensionPattern, isWorldPattern } from '@pumpkin-plugins/distant-horizons-support-api';

/** An optional world name pattern, with the same rules as the plugin API. */
export function worldPattern(description: string, example: string): Field<string | undefined> {
    return str({
        description,
        example,
        check: { test: isWorldPattern, expected: 'a world name pattern of letters, digits, _ - : @ . and * ?' },
    });
}

/** An optional dimension pattern, with the same rules as the plugin API. */
export function dimensionPattern(description: string, example: string): Field<string | undefined> {
    return str({
        description,
        example,
        check: { test: isDimensionPattern, expected: 'a dimension pattern such as "minecraft:the_nether"' },
    });
}

/** A list of plugin names as Pumpkin reports them; `"*"` stands for every plugin. */
export function pluginNames(options: { description: string; default: string[] }): Field<string[]> {
    return field<string[]>({
        type: 'string[]',
        description: options.description,
        default: options.default,
        expected: 'a list of plugin names like ["ArenaPlugin"], or ["*"] for every plugin',
        example: options.default,
        parse: (raw) =>
            Array.isArray(raw) && raw.every((name) => typeof name === 'string' && name.length > 0)
                ? { ok: true, value: raw }
                : { ok: false },
        format: (names) => `[${names.map(tomlString).join(', ')}]`,
    }) as Field<string[]>;
}

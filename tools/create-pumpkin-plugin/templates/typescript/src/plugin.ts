import { Plugin, registerPlugin } from '@pumpkin-plugins/pumpkin-api';
import type { PluginMetadata } from 'pumpkin:plugin/metadata@0.2.0';

class StarterPlugin extends Plugin {
    metadata(): PluginMetadata {
        return {
            name: '__PLUGIN_NAME__',
            version: __PLUGIN_VERSION__,
            authors: [],
            description: 'A Pumpkin plugin.',
            dependencies: [],
            permissions: [],
        };
    }
}

registerPlugin(new StarterPlugin());

export * from '@pumpkin-plugins/pumpkin-api';

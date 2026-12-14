import { Command } from 'pumpkin:plugin/command@0.2.0';
import type { Context } from 'pumpkin:plugin/context@0.2.0';
import * as logging from 'pumpkin:plugin/logging@0.2.0';
import type { PluginMetadata } from 'pumpkin:plugin/metadata@0.2.0';
import { ipcSend } from '@pumpkin-plugins/plugin-kit/ipc';
import { Plugin, registerPlugin } from '@pumpkin-plugins/pumpkin-api';
import { PieClient } from '../../../../src/index.ts';

/** Resolve the session's expansion without blocking its owner during synchronous IPC. */
class PieSessionReader extends Plugin {
    metadata(): PluginMetadata {
        return {
            name: 'PieSessionReader',
            version: __PLUGIN_VERSION__,
            authors: [],
            description: 'PumpkinPIE session reader integration fixture',
            dependencies: [],
            permissions: [],
        };
    }

    override onLoad(ctx: Context): void {
        super.onLoad(ctx);
        const client = new PieClient(ipcSend);
        const command = new Command(['readpiesession'], 'Resolve placeholders from the session fixture');
        this.registerCommand(ctx, command, () => {
            const batch = client.resolveBatch([
                { text: 'left=%piesession_echo%', viewer: 'Casey' },
                { text: 'right=%piesession_echo%', viewer: 'Morgan' },
                { text: '%piesession_decline%', viewer: 'Casey' },
                { text: '%missing_piesession_value%', viewer: 'Casey' },
            ]);
            const argument = client.getValue('piesession_echo', 'ArgViewer', 'argument-value');
            logging.log('info', `PieSessionReader: ${JSON.stringify({ batch, argument })}`);
            return 1;
        });
    }
}

registerPlugin(new PieSessionReader());

export * from '@pumpkin-plugins/pumpkin-api';

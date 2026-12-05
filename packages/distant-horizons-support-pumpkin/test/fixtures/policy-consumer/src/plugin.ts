import type { Context } from 'pumpkin:plugin/context@0.1.0';
import * as logging from 'pumpkin:plugin/logging@0.1.0';
import type { PluginMetadata } from 'pumpkin:plugin/metadata@0.1.0';
import { DistantHorizonsSupportClient, UnavailableError } from '@pumpkin-plugins/distant-horizons-support-api';
import { ipcSend } from '@pumpkin-plugins/plugin-kit/ipc';
import { Plugin, registerPlugin } from '@pumpkin-plugins/pumpkin-api';

const FIXTURE_NAME = 'DistantHorizonsPolicyFixture';

/** Sets, reads and clears a world policy through the live Distant Horizons Support plugin. */
class DistantHorizonsPolicyFixture extends Plugin {
    private taskId: number | undefined;

    metadata(): PluginMetadata {
        return {
            name: FIXTURE_NAME,
            version: __PLUGIN_VERSION__,
            authors: [],
            description: 'Distant Horizons policy API consumer integration fixture',
            dependencies: [],
            permissions: [],
        };
    }

    override onLoad(context: Context): void {
        super.onLoad(context);
        this.taskId = this.scheduleRepeatingTask(1, 10, () => this.exercise());
    }

    override onUnload(context: Context): void {
        this.stop();
        super.onUnload(context);
    }

    private exercise(): void {
        try {
            const dh = new DistantHorizonsSupportClient(ipcSend);
            const hello = dh.hello();
            const expires = dh.setWorldPolicy({ world: 'world' }, { render_distance: 0 }, 30);
            const disabled = dh.getPolicy('world', 'minecraft:overworld');
            const renewed = dh.renew();
            const listed = dh.list();
            const player = dh.getPlayer('Nobody');
            const cleared = dh.clearAll();
            const restored = dh.getPolicy('world', 'minecraft:overworld');
            logging.log(
                'info',
                `${FIXTURE_NAME}: ${JSON.stringify({ hello, expires, disabled, renewed, listed, player, cleared, restored })}`,
            );
            this.stop();
        } catch (error) {
            // Distant Horizons Support may load after this fixture.
            if (error instanceof UnavailableError) return;
            logging.log('error', `${FIXTURE_NAME}: policy API failed: ${String(error)}`);
            this.stop();
        }
    }

    private stop(): void {
        if (this.taskId !== undefined) this.cancelTask(this.taskId);
        this.taskId = undefined;
    }
}

registerPlugin(new DistantHorizonsPolicyFixture());

export * from '@pumpkin-plugins/pumpkin-api';

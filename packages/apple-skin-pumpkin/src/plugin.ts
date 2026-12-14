import type { Context } from 'pumpkin:plugin/context@0.2.0';
import type { PlayerJoinEvent, PlayerLeaveEvent } from 'pumpkin:plugin/event@0.2.0';
import { ansi } from '@pumpkin-plugins/minecraft-colors';
import { hostLogger } from '@pumpkin-plugins/plugin-kit/host';
import { taggedLogger } from '@pumpkin-plugins/plugin-kit/logger';
import { PluginBase, registerPlugin } from '@pumpkin-plugins/plugin-kit/plugin';
import { info } from './info.ts';
import { PlayerSync } from './platform/player-sync.ts';

/** Tells AppleSkin clients the server's hunger values, which vanilla keeps to itself. */
class AppleSkinPumpkin extends PluginBase {
    private readonly sync = new PlayerSync(taggedLogger(ansi.named.name(info.name), hostLogger));

    constructor() {
        super(info, __PLUGIN_VERSION__);
    }

    /** Tracks client lifecycle changes and reads hunger at the end of each tick. */
    protected onPluginLoad(ctx: Context): void {
        this.registerEvent(ctx, 'player-join', (_srv, evt: PlayerJoinEvent) => {
            this.sync.joined(evt.player);
        });
        this.registerEvent(ctx, 'player-leave', (_srv, evt: PlayerLeaveEvent) => {
            this.sync.left(evt.player);
        });
        this.registerEvent(ctx, 'player-register-channel', (_srv, evt) => {
            if (!evt.cancelled) this.sync.channelRegistered(evt.player, evt.channel);
        });
        for (const event of ['player-respawn', 'player-changed-world'] as const) {
            this.registerEvent(ctx, event, (_srv, evt) => {
                this.sync.requestRefresh(evt.player);
            });
        }
        this.registerEvent(ctx, 'server-tick-end', (srv) => {
            this.sync.tick(srv);
        });
    }
}

registerPlugin(new AppleSkinPumpkin());

export { handleTask } from '@pumpkin-plugins/plugin-kit/plugin';
export * from '@pumpkin-plugins/pumpkin-api';

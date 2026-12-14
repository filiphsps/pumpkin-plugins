import type { Context } from 'pumpkin:plugin/context@0.2.0';
import type {
    PlayerChangedWorldEvent,
    PlayerItemHeldEvent,
    PlayerJoinEvent,
    PlayerLeaveEvent,
    PlayerMoveEvent,
    PlayerRespawnEvent,
    PlayerSwapHandsEvent,
    PlayerTeleportEvent,
} from 'pumpkin:plugin/event@0.2.0';
import type { PluginBase } from '@pumpkin-plugins/plugin-kit/plugin';
import type { LightSync } from './light-sync.ts';

/** Refreshes a player's lights after the events that can change what they hold, where they are or their world. */
export function registerPlayerEvents(plugin: PluginBase, ctx: Context, sync: LightSync): void {
    plugin.registerEvent(ctx, 'player-join', (_server, event: PlayerJoinEvent) => {
        sync.forgetPlayer(event.player.getName());
        sync.deferPlayerSync(event.player.getName(), 2);
    });
    plugin.registerEvent(ctx, 'player-leave', (_server, event: PlayerLeaveEvent) => {
        const playerName = event.player.getName();
        sync.forgetPlayer(playerName);
        sync.cancelPlayerSync(playerName);
    });
    plugin.registerEvent(ctx, 'player-item-held', (_server, event: PlayerItemHeldEvent) => {
        sync.deferPlayerSync(event.player.getName());
    });
    plugin.registerEvent(ctx, 'player-swap-hands', (_server, event: PlayerSwapHandsEvent) => {
        sync.deferPlayerSync(event.player.getName());
    });
    for (const eventType of [
        'block-place',
        'player-item-consume',
        'player-drop-item',
        'player-bucket-empty',
        'player-bucket-fill',
        'inventory-click',
        'inventory-close',
        'inventory-creative',
        'inventory-drag',
    ] as const) {
        plugin.registerEvent(ctx, eventType, (_server, event) => {
            sync.deferPlayerSync(event.player.getName());
        });
    }
    plugin.registerEvent(ctx, 'player-move', (_server, event: PlayerMoveEvent) => {
        sync.syncMovedPlayer(event.player, event.toPosition);
    });
    plugin.registerEvent(ctx, 'player-teleport', (_server, event: PlayerTeleportEvent) => {
        sync.deferPlayerSync(event.player.getName());
    });
    plugin.registerEvent(ctx, 'player-changed-world', (_server, event: PlayerChangedWorldEvent) => {
        sync.forgetPlayer(event.player.getName());
        sync.deferPlayerSync(event.player.getName());
    });
    plugin.registerEvent(ctx, 'player-respawn', (_server, event: PlayerRespawnEvent) => {
        sync.forgetPlayer(event.player.getName());
        sync.deferPlayerSync(event.player.getName());
    });
}

import type { Context } from 'pumpkin:plugin/context@0.2.0';
import type {
    EntityRemoveEvent,
    ItemDespawnEvent,
    ItemMergeEvent,
    ItemSpawnEvent,
    PlayerChangedWorldEvent,
    PlayerDropItemEvent,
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
import type { DroppedItemLightLevels } from './lights/dropped-items.ts';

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
    // `lowest` asks to run after other plugins so `cancelled` is final. Pumpkin 0.3.0+26.4-26.70
    // ignores priority and runs handlers in registration order, so a later plugin can still cancel.
    plugin.registerEvent(
        ctx,
        'player-drop-item',
        (_server, event: PlayerDropItemEvent) => {
            sync.deferPlayerSync(event.player.getName());
            sync.trackPlayerDrop(event);
        },
        'lowest',
    );
}

/** Tracks dropped items for the entity refresh, with `lowest` priority as for the drop event. */
export function registerDroppedItemEvents(
    plugin: PluginBase,
    ctx: Context,
    droppedItemLevels: DroppedItemLightLevels,
): void {
    plugin.registerEvent(
        ctx,
        'item-spawn',
        (_server, event: ItemSpawnEvent) => {
            if (!event.cancelled) droppedItemLevels.recordSpawn(event.entityId, event.itemName);
        },
        'lowest',
    );
    plugin.registerEvent(
        ctx,
        'item-merge',
        (_server, event: ItemMergeEvent) => {
            if (!event.cancelled) droppedItemLevels.merge(event.entityId, event.targetId);
        },
        'lowest',
    );
    plugin.registerEvent(
        ctx,
        'item-despawn',
        (_server, event: ItemDespawnEvent) => {
            if (!event.cancelled) droppedItemLevels.remove(event.entityId);
        },
        'lowest',
    );
    plugin.registerEvent(ctx, 'entity-remove', (_server, event: EntityRemoveEvent) => {
        droppedItemLevels.remove(event.entityId);
    });
}

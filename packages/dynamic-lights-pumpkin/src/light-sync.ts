import type { PlayerJoinEvent } from 'pumpkin:plugin/event@0.2.0';
import type { Server } from 'pumpkin:plugin/server@0.2.0';
import * as uuid from 'pumpkin:plugin/uuid@0.2.0';
import { cancelTask, scheduleDelayed } from '@pumpkin-plugins/plugin-kit/host';
import { disposeWasiResource } from '@pumpkin-plugins/plugin-kit/wasi-resource';
import type { BlockPosition, ClientLightTracker } from './lights/client-light.ts';
import type { EntityLightTracker } from './lights/entity-lights.ts';
import type { HeldItemLightLevels } from './lights/held-items.ts';
import type { PlayerLightPreferences } from './lights/player-preferences.ts';
import { readEntityLights, readHeldLight } from './platform/player-lights.ts';

/** Keeps each player's client-side lights in step with what they hold and the light sources around them. */
export class LightSync {
    private readonly playerBlockPositions = new Map<string, BlockPosition>();
    private readonly playerWorlds = new Map<string, string>();
    private readonly pendingSyncs = new Map<string, number>();

    constructor(
        private readonly preferences: PlayerLightPreferences,
        private readonly tracker: ClientLightTracker,
        private readonly entityTracker: EntityLightTracker,
        private readonly lightLevels: HeldItemLightLevels,
        private readonly entityLevels: ReadonlyMap<string, number>,
    ) {}

    /** Sends the player's held light now, or clears it when they turned dynamic lights off. */
    syncPlayer(player: PlayerJoinEvent['player']): void {
        const playerName = player.getName();
        if (!this.preferences.isEnabled(uuid.toString(player.getId()))) {
            this.tracker.reset(playerName, player);
            return;
        }
        const light = readHeldLight(player, this.lightLevels);
        this.observeWorld(playerName, light.worldId);
        this.playerBlockPositions.set(playerName, light.position);
        this.tracker.sync(playerName, player, light.lightPosition, light.level);
    }

    /** Schedules a refresh only when a move takes the player into another block. */
    syncMovedPlayer(player: PlayerJoinEvent['player'], precisePosition: [number, number, number]): void {
        const playerName = player.getName();
        const [x, y, z] = precisePosition;
        const previous = this.playerBlockPositions.get(playerName);
        if (previous?.x === Math.floor(x) && previous.y === Math.floor(y) && previous.z === Math.floor(z)) return;
        this.deferPlayerSync(playerName);
    }

    /**
     * Refreshes the player's held light after the current event has finished, at most once per player at a time.
     *
     * @param delay - Ticks to wait; defaults to one.
     */
    deferPlayerSync(playerName: string, delay = 1): void {
        if (this.pendingSyncs.has(playerName)) return;
        const task = scheduleDelayed(delay, (server) => {
            this.pendingSyncs.delete(playerName);
            const player = server.getPlayerByName(playerName);
            if (player == null) return;
            try {
                this.syncPlayer(player);
            } finally {
                disposeWasiResource(player);
            }
        });
        this.pendingSyncs.set(playerName, task);
    }

    /** Cancels the player's pending refresh, if one is scheduled. */
    cancelPlayerSync(playerName: string): void {
        const pending = this.pendingSyncs.get(playerName);
        if (pending !== undefined) cancelTask(pending);
        this.pendingSyncs.delete(playerName);
    }

    /** Forgets the lights and position tracked for the player, without changing their client. */
    forgetPlayer(playerName: string): void {
        this.tracker.forget(playerName);
        this.playerBlockPositions.delete(playerName);
        this.playerWorlds.delete(playerName);
    }

    /** Refreshes the entity and dropped-item lights each online player can see. */
    syncEntityLights(server: Server): void {
        const players = server.getAllPlayers();
        try {
            for (const player of players) this.syncPlayerEntities(player);
        } finally {
            for (const player of players) disposeWasiResource(player);
        }
    }

    /** Toggles one player's dynamic lights and immediately clears them when disabling. */
    togglePlayerLights(player: PlayerJoinEvent['player']): boolean {
        const enabled = this.preferences.toggle(uuid.toString(player.getId()));
        if (enabled) this.syncPlayer(player);
        else {
            this.tracker.reset(player.getName(), player);
        }
        return enabled;
    }

    /** Cancels every scheduled refresh. */
    cancelPendingSyncs(): void {
        for (const task of this.pendingSyncs.values()) cancelTask(task);
        this.pendingSyncs.clear();
    }

    /** Restores the client blocks this plugin changed for the player. */
    resetPlayer(player: PlayerJoinEvent['player']): void {
        this.tracker.reset(player.getName(), player);
    }

    /** Forgets every tracked light and position, without changing any client. */
    clear(): void {
        this.tracker.clear();
        this.playerBlockPositions.clear();
        this.playerWorlds.clear();
    }

    private observeWorld(playerName: string, worldId: string): void {
        if (this.playerWorlds.get(playerName) !== worldId) this.forgetPlayer(playerName);
        this.playerWorlds.set(playerName, worldId);
    }

    private syncPlayerEntities(player: PlayerJoinEvent['player']): void {
        const playerName = player.getName();
        if (!this.preferences.isEnabled(uuid.toString(player.getId()))) {
            this.entityTracker.remove(playerName, player);
            return;
        }
        const lights = readEntityLights(player, this.entityLevels, this.lightLevels);
        this.observeWorld(playerName, lights.worldId);
        this.entityTracker.sync(playerName, player, lights.visible);
    }
}

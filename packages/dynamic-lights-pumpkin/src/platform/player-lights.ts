import type { Player } from 'pumpkin:plugin/player@0.2.0';
import type { Entity } from 'pumpkin:plugin/world@0.2.0';
import { disposeWasiResource } from '@pumpkin-plugins/plugin-kit/wasi-resource';
import type { BlockPosition } from '../lights/client-light.ts';
import type { VisibleEntityLight } from '../lights/entity-lights.ts';
import type { HeldItemLightLevels } from '../lights/held-items.ts';
import { findClientLightPosition } from './client-light-position.ts';

/** Reads the held source and its safe client position from the player's current world. */
export function readHeldLight(player: Player, levels: HeldItemLightLevels | undefined) {
    const position = blockPosition(player.getPosition());
    const world = player.getWorld();
    try {
        const right = player.getItemInHand('right');
        let level: number;
        try {
            const left = player.getItemInHand('left');
            try {
                level = levels?.levelForHands(right?.getRegistryKey(), left?.getRegistryKey()) ?? 0;
            } finally {
                disposeWasiResource(left);
            }
        } finally {
            disposeWasiResource(right);
        }
        const lightPosition = level === 0 ? position : findClientLightPosition(world, position);
        return {
            worldId: world.getId(),
            position,
            lightPosition: lightPosition ?? position,
            level: lightPosition === undefined ? 0 : level,
        };
    } finally {
        disposeWasiResource(world);
    }
}

/** Reads nearby source positions, releasing acquired handles even when a host query fails. */
export function readEntityLights(
    player: Player,
    entityLevels: ReadonlyMap<string, number>,
    itemLevels: HeldItemLightLevels,
) {
    const world = player.getWorld();
    try {
        const entities = nearbyEntities(player);
        try {
            const visible: VisibleEntityLight[] = [];
            for (const entity of entities) {
                const type = entity.getType();
                const itemLevel = type === 'item' ? readDroppedLight(entity, itemLevels) : 0;
                const level = itemLevel || entityLevels.get(type) || 0;
                if (level === 0) continue;
                const position = findClientLightPosition(world, blockPosition(entity.getPosition()));
                if (position !== undefined) visible.push({ entityId: entity.getId(), position, level });
            }
            return { worldId: world.getId(), visible };
        } finally {
            for (const entity of entities) disposeWasiResource(entity);
        }
    } finally {
        disposeWasiResource(world);
    }
}

function nearbyEntities(player: Player): Entity[] {
    const self = player.asEntity();
    try {
        return self.getNearbyEntities(15, 15, 15);
    } finally {
        disposeWasiResource(self);
    }
}

function readDroppedLight(entity: Entity, itemLevels: HeldItemLightLevels): number {
    const stack = entity.getItemStack();
    try {
        return itemLevels.level(stack?.getRegistryKey());
    } finally {
        disposeWasiResource(stack);
    }
}

/** Converts a precise entity location to its containing block. */
export function blockPosition([x, y, z]: [number, number, number]): BlockPosition {
    return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}

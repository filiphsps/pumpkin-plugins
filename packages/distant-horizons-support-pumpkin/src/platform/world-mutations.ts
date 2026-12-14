import { disposeWasiResource } from '@pumpkin-plugins/plugin-kit/wasi-resource';
import type { EventPayload } from '@pumpkin-plugins/pumpkin-api';
import type { Sessions } from '../session.ts';

/** Events that identify both the world and the blocks whose cached terrain may have changed. */
export const WORLD_MUTATIONS = [
    'block-place',
    'block-break',
    'block-destroy',
    'block-grow',
    'block-form',
    'entity-block-form',
    'leaves-decay',
    'player-bucket-empty',
    'player-bucket-fill',
    'block-spread',
    'block-from-to',
    'block-explode',
    'entity-explode',
] as const;

type Mutation = EventPayload<(typeof WORLD_MUTATIONS)[number]>;

/** Invalidates accepted changes in their target world, grouping explosions by LOD section. */
export function invalidateMutation(sessions: Pick<Sessions, 'changed' | 'changedMany'>, event: Mutation): void {
    if (event.cancelled) return;
    if (!('targetWorld' in event)) {
        // Only placement needs an owned world handle. The dispatcher owns every targetWorld.
        const world = event.player.getWorld();
        try {
            sessions.changed(world.getName(), event.blockPos.x, event.blockPos.z);
        } finally {
            disposeWasiResource(world);
        }
        return;
    }

    const level = event.targetWorld.getName();
    if ('affectedBlocks' in event) {
        sessions.changedMany(level, event.affectedBlocks);
        return;
    }
    const pos = 'targetPos' in event ? event.targetPos : 'toPos' in event ? event.toPos : event.blockPos;
    sessions.changed(level, pos.x, pos.z);
}

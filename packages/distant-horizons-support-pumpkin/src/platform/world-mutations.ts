import type { BlockGrowEvent, BlockSpreadEvent } from 'pumpkin:plugin/event@0.2.0';
import type { Sessions } from '../session.ts';

type MutationWorld = BlockGrowEvent['targetWorld'];
type MutationPosition = { x: number; z: number };
type MutationSessions = Pick<Sessions, 'changedMany'>;

/** Invalidates a grown position when Pumpkin accepts its growth event. */
export function invalidateBlockGrow(sessions: MutationSessions, event: BlockGrowEvent): void {
    invalidateMutation(sessions, event.targetWorld, [{ x: event.blockPos.x, z: event.blockPos.z }], event.cancelled);
}

/** Invalidates the changed target of an accepted Pumpkin spread event. */
export function invalidateBlockSpread(sessions: MutationSessions, event: BlockSpreadEvent): void {
    invalidateMutation(sessions, event.targetWorld, [{ x: event.targetPos.x, z: event.targetPos.z }], event.cancelled);
}

function invalidateMutation(
    sessions: MutationSessions,
    world: MutationWorld,
    positions: readonly MutationPosition[],
    cancelled: boolean,
): void {
    // The event is returned to Pumpkin with this world handle; ownership transfers back to the host.
    if (!cancelled) sessions.changedMany(world.getName(), positions);
}

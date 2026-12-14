import type { World } from 'pumpkin:plugin/world@0.2.0';
import { findLightPosition, type BlockPosition } from '../lights/client-light.ts';

/** Finds a safe client-light position without visually replacing a real block. */
export function findClientLightPosition(world: World, position: BlockPosition): BlockPosition | undefined {
    return findLightPosition(position, (candidate) => world.getBlockState(candidate).isAir);
}

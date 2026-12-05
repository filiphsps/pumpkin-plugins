import type { ResolvedPolicy } from '@pumpkin-plugins/distant-horizons-support-api';
import type { Settings } from '../config/schema.ts';
import { PolicyRegistry } from './registry.ts';
import { resolvePolicy } from './resolve.ts';

/** The configured world policies together with the policies other plugins set at runtime. */
export class LodPolicies {
    /** Policies other plugins set at runtime. */
    readonly runtime: PolicyRegistry;

    /**
     * Creates the policies for one plugin load.
     * @param now - Monotonic milliseconds for policy expiry.
     */
    constructor(
        private readonly settings: Pick<Settings, 'render_distance' | 'world_policies' | 'api'>,
        now: () => number,
    ) {
        this.runtime = new PolicyRegistry(now, settings.api.max_entries_per_plugin);
    }

    /** Changes whenever a runtime policy is added, replaced, removed or expires. */
    get revision(): number {
        return this.runtime.revision;
    }

    /** Resolves the policy for a world, and for a player in it when one is named. */
    resolve(world: string, dimension: string, player?: string): ResolvedPolicy {
        return resolvePolicy(this.settings, this.runtime, world, dimension, player);
    }

    /** Drops expired runtime policies. */
    tick(): void {
        this.runtime.prune();
    }
}

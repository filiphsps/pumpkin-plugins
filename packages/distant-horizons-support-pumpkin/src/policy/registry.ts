import type {
    LodPolicy,
    PlayerPolicyEntry,
    WorldPolicyEntry,
    WorldSelector,
} from '@pumpkin-plugins/distant-horizons-support-api';
import type { RuntimePolicies } from './resolve.ts';

interface Entry {
    expiresAt: number;
    policy: LodPolicy;
    ttlMs: number;
}
interface WorldEntry extends Entry {
    dimension: string;
    world: string;
}
interface PlayerEntry extends Entry {
    player: string;
}
interface Owned {
    players: Map<string, PlayerEntry>;
    worlds: Map<string, WorldEntry>;
}

const selectorKey = (world: string, dimension: string) => `${world}\u0000${dimension}`;

/**
 * Policies other plugins set at runtime, kept apart per plugin. Each policy expires unless its plugin
 * renews it, so a plugin that stops leaves nothing behind. `revision` changes whenever the set of
 * policies in force changes, so sessions know when to apply them again.
 */
export class PolicyRegistry implements RuntimePolicies {
    private readonly owners = new Map<string, Owned>();
    private changes = 0;

    /**
     * Creates an empty registry.
     * @param now - Monotonic milliseconds.
     * @param maxEntries - How many world and player policies one plugin may keep at once.
     */
    constructor(
        private readonly now: () => number,
        private readonly maxEntries: number,
    ) {}

    /** Changes whenever a policy is added, replaced, removed or expires. */
    get revision(): number {
        return this.changes;
    }

    /**
     * Sets or replaces a plugin's world policy for one selector.
     * @returns False when the plugin is at its entry limit and this is a new selector.
     */
    setWorld(owner: string, selector: WorldSelector, policy: LodPolicy, ttlSeconds: number): boolean {
        const world = selector.world ?? '*',
            dimension = selector.dimension ?? '*';
        const owned = this.owned(owner);
        const key = selectorKey(world, dimension);
        if (!owned.worlds.has(key) && this.count(owned) >= this.maxEntries) return false;
        const ttlMs = ttlSeconds * 1000;
        owned.worlds.set(key, { world, dimension, policy, ttlMs, expiresAt: this.now() + ttlMs });
        this.changes++;
        return true;
    }

    /** Removes a plugin's world policy for exactly this selector, returning whether there was one. */
    clearWorld(owner: string, selector: WorldSelector): boolean {
        const removed =
            this.owners.get(owner)?.worlds.delete(selectorKey(selector.world ?? '*', selector.dimension ?? '*')) ??
            false;
        if (removed) this.changed(owner);
        return removed;
    }

    /**
     * Sets or replaces a plugin's policy for one player.
     * @returns False when the plugin is at its entry limit and this is a new player.
     */
    setPlayer(owner: string, player: string, policy: LodPolicy, ttlSeconds: number): boolean {
        const owned = this.owned(owner);
        if (!owned.players.has(player) && this.count(owned) >= this.maxEntries) return false;
        const ttlMs = ttlSeconds * 1000;
        owned.players.set(player, { player, policy, ttlMs, expiresAt: this.now() + ttlMs });
        this.changes++;
        return true;
    }

    /** Removes a plugin's policy for one player, returning whether there was one. */
    clearPlayer(owner: string, player: string): boolean {
        const removed = this.owners.get(owner)?.players.delete(player) ?? false;
        if (removed) this.changed(owner);
        return removed;
    }

    /** Removes every policy of one plugin, returning how many there were. */
    clearAll(owner: string): number {
        const owned = this.owners.get(owner);
        if (!owned) return 0;
        const removed = this.count(owned);
        this.owners.delete(owner);
        if (removed > 0) this.changes++;
        return removed;
    }

    /** Restarts the expiry time of every policy of one plugin, returning how many it has. */
    renew(owner: string): number {
        this.prune();
        const owned = this.owners.get(owner);
        if (!owned) return 0;
        const now = this.now();
        for (const entry of [...owned.worlds.values(), ...owned.players.values()]) entry.expiresAt = now + entry.ttlMs;
        return this.count(owned);
    }

    /** Lists one plugin's policies with their remaining lifetime. */
    list(owner: string): { worlds: WorldPolicyEntry[]; players: PlayerPolicyEntry[] } {
        this.prune();
        const owned = this.owners.get(owner);
        const now = this.now();
        const left = (entry: Pick<Entry, 'expiresAt'>) => Math.max(0, Math.ceil((entry.expiresAt - now) / 1000));
        return {
            worlds: [...(owned?.worlds.values() ?? [])].map(({ world, dimension, policy, ...entry }) => ({
                world,
                dimension,
                policy,
                expires_in_seconds: left(entry),
            })),
            players: [...(owned?.players.values() ?? [])].map(({ player, policy, ...entry }) => ({
                player,
                policy,
                expires_in_seconds: left(entry),
            })),
        };
    }

    /** Names of the plugins that have policies in force. */
    ownerNames(): string[] {
        return [...this.owners.keys()];
    }

    /** Drops expired policies. Call once per tick; reads also prune. */
    prune(): void {
        const now = this.now();
        for (const [owner, owned] of this.owners) {
            let expired = false;
            for (const [key, entry] of owned.worlds) {
                if (entry.expiresAt > now) continue;
                owned.worlds.delete(key);
                expired = true;
            }
            for (const [key, entry] of owned.players) {
                if (entry.expiresAt > now) continue;
                owned.players.delete(key);
                expired = true;
            }
            if (expired) this.changed(owner);
        }
    }

    /** World policies in force from every plugin. */
    *worlds(): Iterable<{ world: string; dimension: string; policy: LodPolicy }> {
        const now = this.now();
        for (const owned of this.owners.values())
            for (const entry of owned.worlds.values()) if (entry.expiresAt > now) yield entry;
    }

    /** Policies in force for one player, from every plugin. */
    *players(player: string): Iterable<LodPolicy> {
        const now = this.now();
        for (const owned of this.owners.values()) {
            const entry = owned.players.get(player);
            if (entry && entry.expiresAt > now) yield entry.policy;
        }
    }

    private owned(owner: string): Owned {
        let owned = this.owners.get(owner);
        if (!owned) {
            owned = { worlds: new Map(), players: new Map() };
            this.owners.set(owner, owned);
        }
        return owned;
    }

    private count(owned: Owned): number {
        return owned.worlds.size + owned.players.size;
    }

    private changed(owner: string): void {
        this.changes++;
        const owned = this.owners.get(owner);
        if (owned && this.count(owned) === 0) this.owners.delete(owner);
    }
}

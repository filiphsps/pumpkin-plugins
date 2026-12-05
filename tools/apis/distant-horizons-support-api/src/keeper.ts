import { type DistantHorizonsSupportClient, RejectedError } from './client.ts';
import { LIMITS, type LodPolicy, type WorldSelector } from './protocol.ts';

/** Whether the keeper's policies are in force, and why not when they aren't. */
export type KeeperState =
    | { kind: 'active' }
    | { kind: 'unavailable'; reason: string }
    | { kind: 'rejected'; code: string; reason: string };

type Desired =
    | { kind: 'world'; selector: WorldSelector; policy: LodPolicy }
    | { kind: 'player'; player: string; policy: LodPolicy };

const worldKey = (selector: WorldSelector) => `world\u0000${selector.world ?? '*'}\u0000${selector.dimension ?? '*'}`;
const playerKey = (player: string) => `player\u0000${player}`;

/**
 * Keeps a plugin's policies in force: it sends them, renews them before they expire, and sends them
 * again when Distant Horizons Support loads after this plugin, restarts or lost them. Call `tick()`
 * from a repeating task and `stop()` when your plugin unloads.
 */
export class PolicyKeeper {
    private readonly desired = new Map<string, Desired>();
    private current: KeeperState | undefined;
    private nextRenewAt = 0;
    private dirty = true;

    private readonly client: DistantHorizonsSupportClient;
    private readonly now: () => number;
    private readonly onChange: (state: KeeperState) => void;
    private readonly ttlSeconds: number;

    /**
     * Creates a keeper with no policies.
     * @param now - Monotonic milliseconds.
     * @param onChange - Called when the state changes.
     * @param ttlSeconds - Lifetime of each policy; the keeper renews after a third of it.
     */
    constructor(
        client: DistantHorizonsSupportClient,
        now: () => number,
        onChange: (state: KeeperState) => void = () => {},
        ttlSeconds: number = LIMITS.ttlSeconds.default,
    ) {
        this.client = client;
        this.now = now;
        this.onChange = onChange;
        this.ttlSeconds = ttlSeconds;
    }

    /** The latest state, or undefined before the first attempt. */
    get state(): KeeperState | undefined {
        return this.current;
    }

    /** Wants a world policy in force; it is sent at once. */
    setWorld(selector: WorldSelector, policy: LodPolicy): void {
        this.desired.set(worldKey(selector), { kind: 'world', selector: { ...selector }, policy: { ...policy } });
        this.sync();
    }

    /** No longer wants a world policy; it is cleared at once. */
    clearWorld(selector: WorldSelector): void {
        if (this.desired.delete(worldKey(selector))) this.attempt(() => this.client.clearWorldPolicy(selector));
    }

    /** Wants a player policy in force; it is sent at once. */
    setPlayer(player: string, policy: LodPolicy): void {
        this.desired.set(playerKey(player), { kind: 'player', player, policy: { ...policy } });
        this.sync();
    }

    /** No longer wants a player policy; it is cleared at once. */
    clearPlayer(player: string): void {
        if (this.desired.delete(playerKey(player))) this.attempt(() => this.client.clearPlayerPolicy(player));
    }

    /** Renews the policies when it is time, and sends them again if the plugin lost them. Call once per game tick or less. */
    tick(): void {
        if (this.now() < this.nextRenewAt) return;
        if (this.dirty) {
            this.sync();
            return;
        }
        this.attempt(() => {
            if (this.desired.size === 0) return;
            if (this.client.renew() < this.desired.size) this.sendAll();
        });
    }

    /** Clears every policy this plugin set and forgets them. Safe to call twice. */
    stop(): void {
        const had = this.desired.size > 0;
        this.desired.clear();
        if (!had) return;
        try {
            this.client.clearAll();
        } catch {
            // The plugin is gone, and with it the policies.
        }
    }

    private sync(): void {
        this.attempt(() => this.sendAll());
    }

    private sendAll(): void {
        for (const entry of this.desired.values()) {
            if (entry.kind === 'world') this.client.setWorldPolicy(entry.selector, entry.policy, this.ttlSeconds);
            else this.client.setPlayerPolicy(entry.player, entry.policy, this.ttlSeconds);
        }
    }

    private attempt(action: () => void): void {
        let state: KeeperState;
        try {
            action();
            state = { kind: 'active' };
            this.dirty = false;
            this.nextRenewAt = this.now() + (this.ttlSeconds * 1000) / 3;
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            state =
                err instanceof RejectedError
                    ? { kind: 'rejected', code: err.code, reason }
                    : { kind: 'unavailable', reason };
            // Try again soon: the plugin may load after this one.
            this.dirty = true;
            this.nextRenewAt = this.now() + 5000;
        }
        if (JSON.stringify(state) !== JSON.stringify(this.current)) {
            this.current = state;
            this.onChange(state);
        }
    }
}

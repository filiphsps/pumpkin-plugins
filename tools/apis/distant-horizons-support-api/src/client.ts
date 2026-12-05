import {
    type ApiError,
    DH_SUPPORT_PLUGIN,
    decodeReply,
    type ErrorCode,
    encodeRequest,
    type HelloInfo,
    type LodPolicy,
    type PlayerInfo,
    type Replies,
    type Request,
    type ResolvedPolicy,
    type WorldSelector,
} from './protocol.ts';

/**
 * Sends one IPC message and returns the answer.
 * @throws {Error} When the recipient isn't loaded or can't answer.
 */
export type SendMessage = (recipient: string, message: Uint8Array) => Uint8Array;

/** Distant Horizons Support isn't installed, isn't loaded yet, or sent an answer this client can't read. */
export class UnavailableError extends Error {}

/** Distant Horizons Support answered with a refusal. */
export class RejectedError extends Error {
    /** The stable error code, for example `not_allowed`. */
    readonly code: ErrorCode;

    /** Wraps a refusal from the plugin. */
    constructor(error: ApiError) {
        super(error.message);
        this.code = error.code;
    }
}

/** Talks to Distant Horizons Support from another plugin. */
export class DistantHorizonsSupportClient {
    private readonly send: SendMessage;
    private readonly recipient: string;

    /**
     * Creates a client.
     * @param send - The plugin's IPC call.
     * @param recipient - The plugin name to send to; the default is the plugin's registered name.
     */
    constructor(send: SendMessage, recipient = DH_SUPPORT_PLUGIN) {
        this.send = send;
        this.recipient = recipient;
    }

    /**
     * Checks that the plugin is installed and what it offers. Safe to call at any time; it changes nothing.
     * @throws {UnavailableError} When the plugin can't be reached.
     */
    hello(): HelloInfo {
        return this.call({ op: 'hello' });
    }

    /**
     * Restricts LODs in the worlds the selector matches, until cleared or until `ttlSeconds` pass
     * without a renewal. Sending it again for the same selector replaces this plugin's earlier policy.
     * @returns Seconds until the policy expires.
     * @throws {UnavailableError} When the plugin can't be reached.
     * @throws {RejectedError} When the plugin refuses, for example because this plugin isn't allowed.
     */
    setWorldPolicy(selector: WorldSelector, policy: LodPolicy, ttlSeconds?: number): number {
        return this.call({
            op: 'set_world_policy',
            ...selector,
            policy,
            ...(ttlSeconds === undefined ? {} : { ttl_seconds: ttlSeconds }),
        }).expires_in_seconds;
    }

    /**
     * Removes this plugin's world policy for exactly this selector.
     * @returns Whether there was one.
     * @throws {UnavailableError} When the plugin can't be reached.
     */
    clearWorldPolicy(selector: WorldSelector): boolean {
        return this.call({ op: 'clear_world_policy', ...selector }).removed;
    }

    /**
     * Restricts LODs for one player in every world, until cleared or until `ttlSeconds` pass without
     * a renewal.
     * @returns Seconds until the policy expires.
     * @throws {UnavailableError} When the plugin can't be reached.
     * @throws {RejectedError} When the plugin refuses.
     */
    setPlayerPolicy(player: string, policy: LodPolicy, ttlSeconds?: number): number {
        return this.call({
            op: 'set_player_policy',
            player,
            policy,
            ...(ttlSeconds === undefined ? {} : { ttl_seconds: ttlSeconds }),
        }).expires_in_seconds;
    }

    /**
     * Removes this plugin's policy for one player.
     * @returns Whether there was one.
     * @throws {UnavailableError} When the plugin can't be reached.
     */
    clearPlayerPolicy(player: string): boolean {
        return this.call({ op: 'clear_player_policy', player }).removed;
    }

    /**
     * Removes every policy this plugin set.
     * @returns How many were removed.
     * @throws {UnavailableError} When the plugin can't be reached.
     */
    clearAll(): number {
        return this.call({ op: 'clear_all' }).removed;
    }

    /**
     * Restarts the expiry time of every policy this plugin set.
     * @returns How many policies were renewed; fewer than you set means some expired or the plugin restarted.
     * @throws {UnavailableError} When the plugin can't be reached.
     */
    renew(): number {
        return this.call({ op: 'renew' }).renewed;
    }

    /**
     * Lists the policies this plugin has set and when they expire.
     * @throws {UnavailableError} When the plugin can't be reached.
     */
    list(): Replies['list'] {
        return this.call({ op: 'list' });
    }

    /**
     * Resolves the policy for a world, and for a player in it when one is named.
     * @throws {UnavailableError} When the plugin can't be reached.
     */
    getPolicy(world: string, dimension: string, player?: string): ResolvedPolicy {
        return this.call({ op: 'get_policy', world, dimension, ...(player === undefined ? {} : { player }) });
    }

    /**
     * What the plugin knows about one player's Distant Horizons client and the policy that applies to them.
     * @throws {UnavailableError} When the plugin can't be reached.
     */
    getPlayer(player: string): PlayerInfo {
        return this.call({ op: 'get_player', player });
    }

    private call<R extends Request>(request: R): Replies[R['op']] {
        let bytes: Uint8Array;
        try {
            bytes = this.send(this.recipient, encodeRequest(request));
        } catch (err) {
            throw new UnavailableError(err instanceof Error ? err.message : String(err));
        }
        const reply = decodeReply(bytes);
        if (!reply)
            throw new UnavailableError(
                `${this.recipient} sent an answer this plugin does not understand (is it an older version?)`,
            );
        if (!reply.ok) throw new RejectedError(reply.error);
        const { ok: _ok, ...result } = reply;
        return result as unknown as Replies[R['op']];
    }
}

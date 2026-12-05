import {
    decodeRequest,
    encodeReply,
    failure,
    type HelloInfo,
    LIMITS,
    type PlayerInfo,
    PROTOCOL_VERSION,
    type Reply,
    type Request,
} from '@pumpkin-plugins/distant-horizons-support-api';
import { ansi } from '@pumpkin-plugins/minecraft-colors';
import type { Logger } from '@pumpkin-plugins/plugin-kit/logger';
import type { Settings } from '../config/schema.ts';
import { PLUGIN_NAME } from '../name.ts';
import { DH_VERSION, PROTOCOL } from '../protocol/constants.ts';
import type { LodPolicies } from './policies.ts';

/** What the API needs from the rest of the plugin. */
export interface PolicyApiOptions {
    readonly log: Logger;
    readonly playerInfo: (name: string) => PlayerInfo;
    readonly policies: LodPolicies;
    readonly settings: Pick<Settings, 'api'>;
    readonly version: string;
}

/**
 * Answers policy messages from other plugins: the format of `@pumpkin-plugins/distant-horizons-support-api`.
 * Each plugin's policies are kept apart under the sender name Pumpkin reports, which a plugin cannot forge.
 */
export class PolicyApi {
    private readonly warned = new Set<string>();
    private readonly announced = new Set<string>();

    constructor(private readonly options: PolicyApiOptions) {}

    /** Decodes, authorizes and answers one message. Never throws: every failure becomes an error reply. */
    handle(sender: string, bytes: Uint8Array): Uint8Array {
        let reply: Reply;
        try {
            const decoded = decodeRequest(bytes);
            reply =
                'request' in decoded
                    ? this.answer(sender, decoded.request)
                    : {
                          ok: false,
                          error: decoded.error,
                          ...(decoded.supported ? { supported: decoded.supported } : {}),
                      };
        } catch (err) {
            this.options.log.warn(`policy request from ${ansi.named.name(sender)} failed: ${String(err)}`);
            reply = failure('invalid_message', 'the request could not be handled');
        }
        return encodeReply(reply);
    }

    private answer(sender: string, request: Request): Reply {
        const { api } = this.options.settings;
        const allowed = api.allowed.includes('*') || api.allowed.includes(sender);
        if (request.op === 'hello') return { ok: true, ...this.hello(allowed) };
        if (!api.enabled)
            return failure('api_disabled', `the policy API is turned off in the ${PLUGIN_NAME} config (api.enabled)`);
        if (!allowed) {
            if (!this.warned.has(sender)) {
                this.warned.add(sender);
                this.options.log.warn(
                    `${ansi.named.name(sender)} asked to use LOD policies, but it is not in api.allowed in the config.`,
                );
            }
            return failure(
                'not_allowed',
                `${sender} may not use LOD policies: add it to api.allowed in the ${PLUGIN_NAME} config`,
            );
        }

        const { runtime } = this.options.policies;
        const ttl = (seconds: number | undefined) => seconds ?? LIMITS.ttlSeconds.default;
        const limit = () =>
            failure(
                'limit_reached',
                `at most ${api.max_entries_per_plugin} policies can be set per plugin (api.max_entries_per_plugin)`,
            );
        runtime.prune();
        switch (request.op) {
            case 'set_world_policy': {
                const { op: _op, policy, ttl_seconds, ...selector } = request;
                if (!runtime.setWorld(sender, selector, policy, ttl(ttl_seconds))) return limit();
                this.firstUse(sender);
                return { ok: true, expires_in_seconds: ttl(ttl_seconds) };
            }
            case 'clear_world_policy': {
                const { op: _op, ...selector } = request;
                return { ok: true, removed: runtime.clearWorld(sender, selector) };
            }
            case 'set_player_policy':
                if (!runtime.setPlayer(sender, request.player, request.policy, ttl(request.ttl_seconds)))
                    return limit();
                this.firstUse(sender);
                return { ok: true, expires_in_seconds: ttl(request.ttl_seconds) };
            case 'clear_player_policy':
                return { ok: true, removed: runtime.clearPlayer(sender, request.player) };
            case 'clear_all':
                return { ok: true, removed: runtime.clearAll(sender) };
            case 'renew':
                return { ok: true, renewed: runtime.renew(sender) };
            case 'list':
                return { ok: true, ...runtime.list(sender) };
            case 'get_policy':
                return { ok: true, ...this.options.policies.resolve(request.world, request.dimension, request.player) };
            case 'get_player':
                return { ok: true, ...this.options.playerInfo(request.player) };
        }
    }

    private hello(allowed: boolean): HelloInfo {
        const { api } = this.options.settings;
        return {
            plugin: PLUGIN_NAME,
            version: this.options.version,
            protocols: [PROTOCOL_VERSION],
            dh: { protocol: PROTOCOL, version: DH_VERSION },
            api: {
                enabled: api.enabled,
                allowed: api.enabled && allowed,
                max_entries: api.max_entries_per_plugin,
                ttl_seconds: { ...LIMITS.ttlSeconds },
            },
        };
    }

    private firstUse(sender: string): void {
        if (this.announced.has(sender)) return;
        this.announced.add(sender);
        this.options.log.info(`${ansi.named.name(sender)} set its first LOD policy.`);
    }
}

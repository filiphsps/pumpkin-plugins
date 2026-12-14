import type { Context } from 'pumpkin:plugin/context@0.2.0';
import type { PlayerCustomPayloadEvent, PlayerLeaveEvent } from 'pumpkin:plugin/event@0.2.0';
import type { IpcMessage, PluginId } from 'pumpkin:plugin/ipc@0.2.0';
import { ansi } from '@pumpkin-plugins/minecraft-colors';
import { WasiDataDir } from '@pumpkin-plugins/plugin-kit/data-dir';
import { hostLogger } from '@pumpkin-plugins/plugin-kit/host';
import { taggedLogger } from '@pumpkin-plugins/plugin-kit/logger';
import { PluginBase, registerPlugin } from '@pumpkin-plugins/plugin-kit/plugin';
import { registerCommands } from '@pumpkin-plugins/plugin-kit/register-commands';
import { monotonicMs } from '@pumpkin-plugins/plugin-kit/wasi-clock';
import { commandHandlers } from './commands/handlers.ts';
import { commands } from './commands/spec.ts';
import { readSettings } from './config/load.ts';
import { info } from './info.ts';
import { LodCache } from './lod/cache.ts';
import { PLUGIN_NAME } from './name.ts';
import { DistantHorizonsPlaceholderService } from './placeholders/service.ts';
import { serverPeers, withPlayer } from './platform/peers.ts';
import { invalidateMutation, WORLD_MUTATIONS } from './platform/world-mutations.ts';
import { CHANNEL, PROTOCOL } from './protocol/messages.ts';
import { Sessions } from './session.ts';

const log = taggedLogger(ansi.named.name(PLUGIN_NAME), hostLogger);

/** Serves Distant Horizons requests from loaded chunks and previously captured terrain. */
class DistantHorizonsSupportPumpkin extends PluginBase {
    private dataDir: WasiDataDir | undefined;
    private placeholders: DistantHorizonsPlaceholderService | undefined;

    constructor() {
        super(info, __PLUGIN_VERSION__);
    }
    /** Loads bounded settings and installs request, tick and world-change handlers. */
    protected onPluginLoad(ctx: Context): void {
        const files = WasiDataDir.open();
        if (!files) throw new Error(`${PLUGIN_NAME} requires access to its data folder`);
        this.dataDir = files;
        try {
            this.initializePlugin(ctx, files);
        } catch (error) {
            this.stopPlaceholders();
            this.disposeDataDir();
            throw error;
        }
    }

    private initializePlugin(ctx: Context, files: WasiDataDir): void {
        const settings = readSettings(files, log);
        const cache = new LodCache(
            files,
            settings.memory_cache_entries,
            settings.disk_cache_entries,
            settings.memory_cache_mb * 1024 * 1024,
        );
        const sessions = new Sessions(settings, cache, log, Date.now, monotonicMs);
        this.placeholders = new DistantHorizonsPlaceholderService({
            sessions,
            cache,
            now: monotonicMs,
            onTransition: (state) => {
                // Stopping the session also fires a transition, after the host logger is gone.
                if (this.placeholders) log.info(`PumpkinPIE provider is ${ansi.named.value(state.kind)}`);
            },
        });
        registerCommands(ctx, commands, commandHandlers(sessions, cache, settings));
        this.registerEvent(ctx, 'player-custom-payload', (_server, event: PlayerCustomPayloadEvent) => {
            if (event.channel !== CHANNEL) return;
            try {
                withPlayer(event.player, settings, (peer) => sessions.receive(peer, event.data));
            } catch (err) {
                const name = event.player.getName();
                sessions.endSession(name);
                log.warn(`DH message from ${ansi.named.name(name)} failed: ${String(err)}`);
            }
        });
        this.registerEvent(ctx, 'player-leave', (_server, event: PlayerLeaveEvent) => {
            sessions.playerLeft(event.player.getName());
        });
        this.registerEvent(ctx, 'server-tick-end', (server) => {
            const peers = serverPeers(server, settings);
            try {
                sessions.tick(peers, server.getMspt());
            } finally {
                peers[Symbol.dispose]();
            }
            try {
                this.placeholders?.tick();
            } catch (err) {
                log.warn(`PumpkinPIE session tick failed: ${String(err)}`);
            }
        });
        // Read-only handlers see final positions and cancellations after other plugins run.
        for (const type of WORLD_MUTATIONS) {
            this.registerEvent(
                ctx,
                type,
                (_server, event) => {
                    invalidateMutation(sessions, event);
                },
                'normal',
                false,
            );
        }
        log.info(
            `serving DH protocol ${ansi.named.number(PROTOCOL)} from loaded chunks and cached terrain. LOD requests never load or generate chunks.`,
        );
    }

    protected override onPluginUnload(_ctx: Context): void {
        this.stopPlaceholders();
        this.disposeDataDir();
    }

    /** Releases the local PumpkinPIE session before the plugin's data directory. */
    private stopPlaceholders(): void {
        const placeholders = this.placeholders;
        this.placeholders = undefined;
        try {
            placeholders?.stop();
        } catch (err) {
            log.warn(`failed to stop PumpkinPIE session: ${String(err)}`);
        }
    }

    /** Routes authenticated provider callbacks to the active expansion router. */
    override handleIpcMessage(sender: PluginId, message: IpcMessage): IpcMessage {
        const placeholders = this.placeholders;
        return placeholders === undefined
            ? super.handleIpcMessage(sender, message)
            : placeholders.handleIpcMessage(sender, message);
    }

    private disposeDataDir(): void {
        const files = this.dataDir;
        this.dataDir = undefined;
        files?.[Symbol.dispose]();
    }
}

registerPlugin(new DistantHorizonsSupportPumpkin());

export { handleCommand, handleTask } from '@pumpkin-plugins/plugin-kit/plugin';
export * from '@pumpkin-plugins/pumpkin-api';

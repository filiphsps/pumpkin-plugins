import type { Context } from 'pumpkin:plugin/context@0.2.0';
import { type IpcMessage, type PluginId, sendIpcMessage } from 'pumpkin:plugin/ipc@0.2.0';
import * as logging from 'pumpkin:plugin/logging@0.2.0';
import type { PluginMetadata } from 'pumpkin:plugin/metadata@0.2.0';
import { scheduleDelayedTask } from 'pumpkin:plugin/scheduler@0.2.0';
import { Plugin, registerPlugin } from '@pumpkin-plugins/pumpkin-api';
import {
    CallbackGuard,
    decodeResult,
    ExpansionRouter,
    encodeRequest,
    PIE_PROVIDER,
    type Request,
    type ResultFor,
    UnavailableError,
} from '../../../../src/index.ts';

const FIXTURE_NAME = 'PieConsumerFixture';
const guard = new CallbackGuard();
const router = new ExpansionRouter(guard);

async function call<R extends Request>(request: R): Promise<ResultFor<R>> {
    guard.assertOutside();
    const input = encodeRequest(request);
    let bytes: Uint8Array;
    try {
        const answer = await sendIpcMessage(PIE_PROVIDER, input);
        if (answer.tag === 'err') throw new Error(answer.val);
        bytes = answer.val;
    } catch {
        throw new UnavailableError('PumpkinPIE transport failed');
    }
    return decodeResult(bytes, request);
}

/** Drives the QuickJS transport and router over real host IPC and logs what the provider returned. */
class PieConsumerFixture extends Plugin {
    metadata(): PluginMetadata {
        return {
            name: FIXTURE_NAME,
            version: __PLUGIN_VERSION__,
            authors: [],
            description: 'PumpkinPIE client integration fixture',
            dependencies: [],
            permissions: [],
        };
    }

    override onLoad(context: Context): void {
        super.onLoad(context);
        router.register('pieconsumer', {
            echo: ({ viewer, argument }) => `${viewer ?? 'server'}:${argument ?? 'none'}`,
        });
        scheduleDelayedTask(1, 1n);
    }

    /** Routes provider callbacks into the expansion router, which checks the sender. */
    override handleIpcMessage(sender: PluginId, message: IpcMessage): IpcMessage {
        return router.handle(sender, message);
    }
}

/** Await the provider so QuickJS can answer callbacks while the request is in flight. */
export async function handleTask(): Promise<void> {
    try {
        const provider = await call({ op: 'ping' });
        const registered = await call({ op: 'register_expansion', namespace: 'pieconsumer', placeholders: ['echo'] });
        const online = await call({ op: 'set_placeholders', text: 'online=%server_online%' });
        const own = await call({ op: 'set_placeholders', text: 'own=%pieconsumer_echo%' });
        const argument = await call({ op: 'get_placeholder_value', id: 'pieconsumer_echo', argument: 'arg' });
        logging.log(
            'info',
            `${FIXTURE_NAME}: ${JSON.stringify({ protocol: provider.protocol, registered, online, own, argument })}`,
        );
    } catch (error) {
        // The provider may load after this plugin. Only retry once the previous call has settled.
        if (error instanceof UnavailableError) {
            scheduleDelayedTask(1, 10n);
            return;
        }
        logging.log('error', `${FIXTURE_NAME}: provider verification failed: ${String(error)}`);
    }
}

registerPlugin(new PieConsumerFixture());

export * from '@pumpkin-plugins/pumpkin-api';

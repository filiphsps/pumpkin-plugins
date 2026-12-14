import type { Command } from 'pumpkin:plugin/command@0.2.0';
import type { Context } from 'pumpkin:plugin/context@0.2.0';
import type { Server } from 'pumpkin:plugin/server@0.2.0';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleCommand, handleEvent, onUnload, Plugin } from './core.ts';

class TestPlugin extends Plugin {
    metadata() {
        return { name: 'test', version: '1', authors: [], description: '', dependencies: [], permissions: [] };
    }
}

const server = {} as Server;

beforeEach(() => {
    onUnload({} as Context);
});

it('writes in-place changes through the borrowed event and releases replaced resources', () => {
    let eventId = -1;
    const context = {
        registerEvent: (id: number) => {
            eventId = id;
        },
    } as unknown as Context;
    const player = { drop: vi.fn(), __isValid: true };
    const original = { drop: vi.fn() };
    const replacement = { drop: vi.fn() };
    const event = {
        getPlayerJoin: () => ({ player, joinMessage: original }),
        setPlayerJoin: vi.fn(() => {
            player.__isValid = false;
        }),
    };
    new TestPlugin().registerEvent(context, 'player-join', (_, data) => {
        data.joinMessage = replacement as never;
    });
    handleEvent(eventId, server, event as never);
    expect(event.setPlayerJoin).toHaveBeenCalledWith({ player, joinMessage: replacement });
    expect(original.drop).toHaveBeenCalledOnce();
    expect(player.drop).not.toHaveBeenCalled();
    expect(replacement.drop).not.toHaveBeenCalled();
});

it('releases owned event fields after a non-blocking handler or a failed callback', () => {
    let eventId = -1;
    const context = {
        registerEvent: (id: number) => {
            eventId = id;
        },
    } as unknown as Context;
    const player = { drop: vi.fn() };
    const event = { getPlayerJoin: () => ({ player }), setPlayerJoin: vi.fn() };
    const plugin = new TestPlugin();
    plugin.registerEvent(context, 'player-join', (_, data) => data, 'normal', false);
    handleEvent(eventId, server, event as never);
    expect(player.drop).toHaveBeenCalledOnce();
    expect(event.setPlayerJoin).not.toHaveBeenCalled();

    plugin.registerEvent(context, 'player-join', () => {
        throw new Error('callback failed');
    });
    expect(() => handleEvent(eventId, server, event as never)).toThrow('callback failed');
    expect(player.drop).toHaveBeenCalledTimes(2);
});

describe('failed callback registration', () => {
    it('releases an event callback when the host rejects registration', () => {
        let eventId = -1;
        const context = {
            registerEvent(handlerId: number) {
                eventId = handlerId;
                throw new Error('Host rejected event');
            },
        } as unknown as Context;
        const handler = vi.fn(() => ({ handled: true }));
        const plugin = new TestPlugin();

        expect(() => plugin.registerEvent(context, 'player-join' as never, handler as never)).toThrow(
            'Host rejected event',
        );
        expect(eventId).not.toBe(-1);

        const event = { getPlayerJoin: vi.fn() };
        handleEvent(eventId, server, event as never);
        expect(event.getPlayerJoin).not.toHaveBeenCalled();
        expect(handler).not.toHaveBeenCalled();
    });

    it('releases a command callback when the host rejects registration after the ID is assigned', () => {
        let commandId = -1;
        const command = {
            executeWithHandlerId(handlerId: number) {
                commandId = handlerId;
            },
        } as unknown as Command;
        const context = {
            registerCommand() {
                throw new Error('Host rejected command');
            },
        } as unknown as Context;
        const handler = vi.fn(() => 7);

        expect(() => new TestPlugin().registerCommand(context, command, handler)).toThrow('Host rejected command');
        expect(commandId).not.toBe(-1);
        expect(() => handleCommand(commandId, {} as never, server, [] as never)).toThrow(`ID ${commandId}`);
        expect(handler).not.toHaveBeenCalled();
    });

    it('releases a command callback when assigning its handler ID throws after mutating the command', () => {
        let commandId = -1;
        const command = {
            executeWithHandlerId(handlerId: number) {
                commandId = handlerId;
                throw new Error('Command rejected handler ID');
            },
        } as unknown as Command;
        const context = { registerCommand: vi.fn() } as unknown as Context;
        const handler = vi.fn(() => 7);

        expect(() => new TestPlugin().registerCommand(context, command, handler)).toThrow(
            'Command rejected handler ID',
        );
        expect(commandId).not.toBe(-1);
        expect(() => handleCommand(commandId, {} as never, server, [] as never)).toThrow(`ID ${commandId}`);
        expect(handler).not.toHaveBeenCalled();
        expect(context.registerCommand).not.toHaveBeenCalled();
    });
});

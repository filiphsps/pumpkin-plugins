import type { CommandSender } from 'pumpkin:plugin/command@0.2.0';
import { describe, expect, it, vi } from 'vitest';
import { commandHandlers } from './handlers.ts';

describe(commandHandlers.name, () => {
    it('toggles the player who ran the command and releases the player handle', () => {
        const toggled: string[] = [];
        const dispose = vi.fn();
        const player = { getName: () => 'Alex', [Symbol.dispose]: dispose };
        const sender = { asPlayer: () => player } as unknown as CommandSender;
        const handlers = commandHandlers({
            togglePlayerLights: (player) => {
                toggled.push(player.getName());
                return false;
            },
        });

        expect(handlers.dynamiclights(sender)).toEqual(['Dynamic lights disabled.']);
        expect(toggled).toEqual(['Alex']);
        expect(dispose).toHaveBeenCalledOnce();
    });
});

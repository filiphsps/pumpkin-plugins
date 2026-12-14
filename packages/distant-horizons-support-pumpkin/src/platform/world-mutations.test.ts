import { describe, expect, it, vi } from 'vitest';
import { invalidateMutation } from './world-mutations.ts';

describe('DH world mutation events', () => {
    it('invalidates the grown block position when the event is not cancelled', () => {
        const sessions = { changed: vi.fn(), changedMany: vi.fn() };
        let disposed = false;
        const world = {
            getName: vi.fn(() => {
                if (disposed) throw new Error('World has been disposed');
                return 'world';
            }),
            [Symbol.dispose]: vi.fn(() => {
                disposed = true;
            }),
        };

        invalidateMutation(sessions, {
            targetWorld: world as never,
            blockPos: { x: 64, y: 70, z: -1 },
            cancelled: false,
        });

        expect(sessions.changed).toHaveBeenCalledWith('world', 64, -1);
        expect(world.getName).toHaveBeenCalledOnce();
        expect(world.getName()).toBe('world');
    });

    it('invalidates the spread target instead of its source when uncancelled', () => {
        const sessions = { changed: vi.fn(), changedMany: vi.fn() };
        let disposed = false;
        const world = {
            getName: vi.fn(() => {
                if (disposed) throw new Error('World has been disposed');
                return 'world';
            }),
            [Symbol.dispose]: vi.fn(() => {
                disposed = true;
            }),
        };

        invalidateMutation(sessions, {
            sourcePos: { x: 1, y: 70, z: 2 },
            targetPos: { x: 65, y: 71, z: -1 },
            targetWorld: world as never,
            newStateId: 3,
            cancelled: false,
        });

        expect(sessions.changed).toHaveBeenCalledWith('world', 65, -1);
        expect(world.getName).toHaveBeenCalledOnce();
        expect(world.getName()).toBe('world');
    });

    it.each(['growth', 'spread'])('preserves the world of a cancelled %s event without invalidating it', (kind) => {
        const sessions = { changed: vi.fn(), changedMany: vi.fn() };
        let disposed = false;
        const world = {
            getName: vi.fn(() => {
                if (disposed) throw new Error('World has been disposed');
                return 'world';
            }),
            [Symbol.dispose]: vi.fn(() => {
                disposed = true;
            }),
        };
        const position = { x: 1, y: 70, z: 2 };

        if (kind === 'growth') {
            invalidateMutation(sessions, {
                targetWorld: world as never,
                blockPos: position,
                cancelled: true,
            });
        } else {
            invalidateMutation(sessions, {
                sourcePos: position,
                targetPos: position,
                targetWorld: world as never,
                newStateId: 3,
                cancelled: true,
            });
        }

        expect(sessions.changed).not.toHaveBeenCalled();
        expect(sessions.changedMany).not.toHaveBeenCalled();
        expect(world.getName).not.toHaveBeenCalled();
        expect(world.getName()).toBe('world');
    });
});

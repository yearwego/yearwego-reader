import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextPaint } from '../src/ui/dom';

const frameBefore = globalThis.requestAnimationFrame;

afterEach(() => {
  vi.useRealTimers();
  globalThis.requestAnimationFrame = frameBefore;
});

describe('waiting for the next paint', () => {
  it('keeps going when the browser draws no frames', async () => {
    vi.useFakeTimers();
    globalThis.requestAnimationFrame = () => 0;
    let resolved = false;
    const done = nextPaint().then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(99);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(resolved).toBe(true);
  });

  it('waits for a frame when there is one', async () => {
    vi.useFakeTimers();
    globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    };
    let resolved = false;
    const done = nextPaint().then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(resolved).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

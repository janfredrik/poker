import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockSound } from '../lib/sound';
import { view } from '../test/fixtures';
import { TopBar } from './TopBar';

vi.mock('../lib/sound', () => ({ clockSound: vi.fn() }));

const MIN = 60000;
const noop = () => {};
const bar = (clock: Partial<ReturnType<typeof view>['clock']>) => {
  const v = view();
  v.settings.rules.levelMinutes = 20;
  v.clock = { ...v.clock, final: false, next: { sb: 20, bb: 40, ante: 0 }, levelMs: 20 * MIN, remainingMs: 20 * MIN, at: Date.now(), ...clock };
  return (
    <TopBar view={v} camOn={false} micOn={false} mediaBusy={false} canMedia onCam={noop} onMic={noop} onCopy={noop} copied={false}
      onStart={noop} onPause={noop} drawerOpen={false} onDrawer={noop} unread={0} watchers={0} />
  );
};
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => { vi.useFakeTimers(); vi.mocked(clockSound).mockClear(); });
afterEach(() => vi.useRealTimers());

it('rings once and marks the clock five minutes before the blinds go up', () => {
  const { container, rerender } = render(bar({ remainingMs: 5 * MIN + 2000 }));
  pass(1000);
  expect(clockSound).not.toHaveBeenCalled();
  pass(2000);
  expect(clockSound).toHaveBeenCalledTimes(1);
  expect(container.querySelector('.clock__time.is-soon')).toBeTruthy();
  rerender(bar({ remainingMs: 5 * MIN + 200 })); // a late server update
  pass(1000);
  expect(clockSound).toHaveBeenCalledTimes(1);
});

it('rings five minutes before the rebuys close', () => {
  const { container } = render(bar({ rebuyEndsInMs: 5 * MIN + 1000 }));
  pass(2000);
  expect(clockSound).toHaveBeenCalledTimes(1);
  expect(container.querySelector('.clock__rebuy.is-soon')).toBeTruthy();
  expect(container.querySelector('.clock__time.is-soon')).toBeNull();
});

it('waits until the last minute on a short level', () => {
  render(bar({ levelMs: 5 * MIN, remainingMs: 5 * MIN }));
  pass(3 * MIN);
  expect(clockSound).not.toHaveBeenCalled();
  pass(MIN + 1000);
  expect(clockSound).toHaveBeenCalledTimes(1);
});

it('stays quiet when the page is opened inside the last five minutes', () => {
  render(bar({ remainingMs: 3 * MIN }));
  pass(5000);
  expect(clockSound).not.toHaveBeenCalled();
});

import { expect, it, vi } from 'vitest';

const saved = vi.hoisted(() => ({ camera: '' }));
vi.mock('./socket', () => ({
  socket: { on: vi.fn(), emit: vi.fn(), id: 'me' },
  call: vi.fn(() => Promise.resolve()),
  prefs: { get: () => saved.camera, set: (_: string, v: string) => { saved.camera = v; } },
}));

import { mesh, STUCK_MS } from './media';
import { socket } from './socket';

class FakeStream {
  constructor(private tracks: any[] = []) { this.tracks = [...tracks]; }
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  addTrack(t: any) { this.tracks.push(t); }
  removeTrack(t: any) { this.tracks = this.tracks.filter((x) => x !== t); }
}

it('switches between cameras, stops the old one, and falls back when a camera will not start', async () => {
  vi.stubGlobal('MediaStream', FakeStream);
  const opened: any[] = [];
  let broken = '';
  const getUserMedia = vi.fn(async (c: any) => {
    expect(opened.every((t) => t.readyState === 'ended')).toBe(true);
    const id = c.video.advanced?.[0].deviceId ?? 'back';
    if (id === broken) throw new DOMException('', 'NotReadableError');
    const track = { kind: 'video', readyState: 'live', getSettings: () => ({ deviceId: id }), stop() { this.readyState = 'ended'; } };
    opened.push(track);
    return new FakeStream([track]);
  });
  vi.stubGlobal('navigator', { mediaDevices: {
    getUserMedia,
    enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'back' }, { kind: 'audioinput', deviceId: 'mic' }, { kind: 'videoinput', deviceId: 'front' }],
  } });
  const current = () => mesh.getSnapshot().local?.getVideoTracks()[0]?.getSettings().deviceId;

  await mesh.setCam(true);
  expect(current()).toBe('back');
  expect(mesh.getSnapshot().cameras).toBe(2);

  await mesh.switchCam();
  expect(current()).toBe('front');
  await mesh.setCam(false);
  await mesh.setCam(true);
  expect(current()).toBe('front');

  broken = 'back';
  await mesh.switchCam();
  expect(mesh.getSnapshot().camOn).toBe(false);
  expect(mesh.getSnapshot().error).toBeTruthy();
  await mesh.setCam(true);
  expect(current()).toBe('front');
});

it('rebuilds a connection that never comes up, on both sides, as a reload would', async () => {
  vi.useFakeTimers();
  const pcs: any[] = [];
  vi.stubGlobal('RTCPeerConnection', class {
    connectionState = 'new';
    senders: any[] = [];
    constructor() { pcs.push(this); }
    addTrack(t: any) { const s = { track: t, replaceTrack: async () => {} }; this.senders.push(s); return s; }
    getTransceivers() { return this.senders; }
    close() { this.connectionState = 'closed'; }
  });
  const handler = (name: string) => (socket.on as any).mock.calls.find((c: any[]) => c[0] === name)[1];
  const emit = socket.emit as any;
  const resets = () => emit.mock.calls.filter((c: any[]) => c[0] === 'rtc:signal' && c[1].data.reset);

  await mesh.setCam(true); // something to send, so the connection should come up
  handler('rtc:peers')([{ socketId: 'me', playerId: 'p1' }, { socketId: 'zz', playerId: 'p2' }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(pcs).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(STUCK_MS);
  expect(pcs[0].connectionState).toBe('closed');
  expect(pcs).toHaveLength(2);
  expect(resets()).toEqual([['rtc:signal', { to: 'zz', data: { reset: true } }]]);

  // A connected peer is left alone.
  pcs[1].connectionState = 'connected';
  pcs[1].onconnectionstatechange();
  await vi.advanceTimersByTimeAsync(STUCK_MS * 2);
  expect(pcs).toHaveLength(2);

  // The other side rebuilt: follow without echoing the reset back.
  await vi.advanceTimersByTimeAsync(5000);
  handler('rtc:signal')({ from: 'zz', data: { reset: true } });
  await vi.advanceTimersByTimeAsync(0);
  expect(pcs).toHaveLength(3);
  expect(resets()).toHaveLength(1);
  // Malformed signals are ignored instead of throwing.
  expect(() => handler('rtc:signal')({ from: 'zz', data: null })).not.toThrow();
  expect(() => handler('rtc:signal')({ from: 'zz', data: 'bad' })).not.toThrow();
  vi.useRealTimers();
});

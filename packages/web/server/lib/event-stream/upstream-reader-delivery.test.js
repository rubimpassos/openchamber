import { afterEach, expect, it, vi } from 'vitest';
import { createUpstreamSseReader } from './upstream-reader.js';

const block = (id) => `data: ${JSON.stringify({ id, type: 'session.metadata.updated', data: { sessionID: 's1', metadata: {} } })}`;
const readers = [];
afterEach(() => {
  for (const reader of readers.splice(0)) reader.stop();
  vi.useRealTimers();
});

it.each(['same chunk', 'next chunk', 'final buffer'])('awaits delivery in the %s before acknowledging or reading ahead', async (layout) => {
  vi.useFakeTimers();
  const release = Promise.withResolvers();
  const received = [];
  let pulls = 0;
  let attempts = 0;
  const chunks = layout === 'same chunk' ? [`${block('e1')}\n\n${block('e2')}\n\n`]
    : layout === 'next chunk' ? [`${block('e1')}\n\n`, `${block('e2')}\n\n`] : [block('e1')];
  const reader = createUpstreamSseReader({
    buildUrl: () => 'http://upstream.invalid/api/event',
    initialLastEventId: 'before',
    stallTimeoutMs: 10,
    fetchImpl: async () => {
      attempts += 1;
      return { ok: true, status: 200, body: new ReadableStream({
        pull(controller) {
          const chunk = chunks[pulls++];
          if (chunk === undefined) controller.close();
          else controller.enqueue(new TextEncoder().encode(chunk));
        },
      }, { highWaterMark: 0 }) };
    },
    onEventAsync(event) {
      received.push(event.eventId);
      if (event.eventId === 'e1') return release.promise;
    },
    onDisconnect() { reader.stop(); },
  });
  readers.push(reader);
  const running = reader.start();
  await vi.advanceTimersByTimeAsync(0);

  expect(received).toEqual(['e1']);
  expect(reader.getLastEventId()).toBe('before');
  expect(pulls).toBe(layout === 'final buffer' ? 2 : 1);
  await vi.advanceTimersByTimeAsync(100);
  expect(attempts).toBe(1);
  expect(received).toEqual(['e1']);
  release.resolve();
  await running;

  expect(received).toEqual(layout === 'final buffer' ? ['e1'] : ['e1', 'e2']);
  expect(reader.getLastEventId()).toBe(layout === 'final buffer' ? 'e1' : 'e2');
});

it.each(['complete block', 'final buffer'])('reconnects a rejected %s delivery from the last completed cursor', async (layout) => {
  vi.useFakeTimers();
  const cursors = [];
  const received = [];
  const failure = new Error('projection failed');
  const errors = [];
  let attempt = 0;
  const reader = createUpstreamSseReader({
    buildUrl: () => 'http://upstream.invalid/api/event',
    reconnectDelayMs: 10,
    stallTimeoutMs: 0,
    fetchImpl: async (_url, { headers }) => {
      cursors.push(headers['Last-Event-ID']);
      const current = ++attempt;
      return { ok: true, status: 200, body: new ReadableStream({
        start(controller) {
          const tail = layout === 'final buffer' && current === 1 ? '' : `\n\n${block('e3')}\n\n`;
          controller.enqueue(new TextEncoder().encode(`${current === 1 ? `${block('e1')}\n\n` : ''}${block('e2')}${tail}`));
          controller.close();
        },
      }) };
    },
    onEventAsync(event) {
      received.push(event.eventId);
      if (event.eventId === 'e2' && attempt === 1) return Promise.reject(failure);
      if (event.eventId === 'e3') queueMicrotask(() => reader.stop());
    },
    onError(error) { errors.push(error); },
  });
  readers.push(reader);
  const running = reader.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(reader.getLastEventId()).toBe('e1');
  expect(received).toEqual(['e1', 'e2']);
  await vi.advanceTimersByTimeAsync(10);
  await running;
  expect(cursors).toEqual([undefined, 'e1']);
  expect(received).toEqual(['e1', 'e2', 'e2', 'e3']);
  expect(errors).toEqual([{ type: 'stream_error', error: failure }]);
  expect(reader.getLastEventId()).toBe('e3');
});

it('finishes a pending delivery before reconnecting a disconnected upstream from its completed cursor', async () => {
  vi.useFakeTimers();
  const release = Promise.withResolvers();
  const cursors = [];
  const received = [];
  let upstream;
  let attempt = 0;
  const reader = createUpstreamSseReader({
    buildUrl: () => 'http://upstream.invalid/api/event', reconnectDelayMs: 10, stallTimeoutMs: 10,
    fetchImpl: async (_url, { headers }) => {
      cursors.push(headers['Last-Event-ID']);
      const current = ++attempt;
      return { ok: true, status: 200, body: new ReadableStream({
        start(controller) {
          upstream = controller;
          controller.enqueue(new TextEncoder().encode(`${block(current === 1 ? 'e1' : 'e2')}\n\n`));
          if (current === 2) controller.close();
        },
      }) };
    },
    onEventAsync(event) { received.push(event.eventId); if (event.eventId === 'e1') return release.promise; },
    onDisconnect() { if (attempt === 2) reader.stop(); },
  });
  readers.push(reader);
  const running = reader.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(received).toEqual(['e1']);
  upstream.error(new Error('upstream disconnected'));
  await vi.advanceTimersByTimeAsync(100);
  expect(cursors).toEqual([undefined]);
  expect(reader.getLastEventId()).toBe('');
  release.resolve();
  await vi.advanceTimersByTimeAsync(10);
  await running;
  expect(cursors).toEqual([undefined, 'e1']);
  expect(received).toEqual(['e1', 'e2']);
  expect(reader.getLastEventId()).toBe('e2');
});

it.each(['stop', 'abort'])('releases a pending delivery on %s without acknowledging it', async (action) => {
  vi.useFakeTimers();
  const release = Promise.withResolvers();
  const controller = new AbortController();
  let deliverySignal;
  const disconnected = [];
  const reader = createUpstreamSseReader({
    signal: controller.signal,
    buildUrl: () => 'http://upstream.invalid/api/event',
    initialLastEventId: 'before',
    stallTimeoutMs: 0,
    fetchImpl: async () => ({ ok: true, status: 200, body: new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode(`${block('e1')}\n\n`)); },
    }) }),
    onEventAsync(_event, signal) { deliverySignal = signal; return release.promise; },
    onDisconnect(status) { disconnected.push(status.reason); },
  });
  readers.push(reader);
  const running = reader.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(deliverySignal?.aborted).toBe(false);
  if (action === 'stop') reader.stop();
  else controller.abort();
  await running;
  release.reject(new Error('late projection rejection'));
  await vi.advanceTimersByTimeAsync(0);
  expect(deliverySignal.aborted).toBe(true);
  expect(reader.getLastEventId()).toBe('before');
  expect(disconnected).toEqual(['stopped']);
});

it('keeps synchronous callback cursor timing and same-chunk delivery without yielding', async () => {
  const received = [];
  const reader = createUpstreamSseReader({
    buildUrl: () => 'http://upstream.invalid/api/event',
    stallTimeoutMs: 0,
    fetchImpl: async () => ({ ok: true, status: 200, body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`${block('e1')}\n\n${block('e2')}\n\n`));
        controller.close();
      },
    }) }),
    onEvent(event) {
      received.push([event.eventId, reader.getLastEventId()]);
      queueMicrotask(() => received.push('microtask'));
    },
    onDisconnect() { reader.stop(); },
  });
  readers.push(reader);
  await reader.start();
  expect(received).toEqual([['e1', 'e1'], ['e2', 'e2'], 'microtask', 'microtask']);
});

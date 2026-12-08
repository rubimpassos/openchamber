import { isServerOffline } from '@/lib/server-offline';
import type { SurfaceHostMessage, SurfaceViewerMessage } from '@openchamber/sdk/schemas';
import { surfaceHostMessageSchema } from '@openchamber/sdk/schemas';
import type { SurfaceController, SurfaceInputEvent } from '@openchamber/sdk';

import { openRuntimeWebSocket } from '@/lib/relay/runtime-socket';
import type { RelayTunnelWebSocket } from '@/lib/relay/tunnel-client';

import type { SurfaceAudioBatch } from './surface-audio';
import { clearRuntimeUrlAuthToken, refreshRuntimeUrlAuthToken } from '@/lib/runtime-auth';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';

export type SurfaceFrame = {
  seq: number;
  width: number;
  height: number;
  mime: 'image/jpeg' | 'image/png';
  bytes: ArrayBuffer;
  title?: string;
  readonly viewId?: string;
  agentActive: boolean;
};

export type SurfacePresentation = Readonly<Pick<Extract<SurfaceHostMessage, { type: 'presented' }>, 'seq' | 'viewId'>>;
export type SurfaceControlState = { controller: SurfaceController; mine: boolean };


export type SurfaceConnectionState =
  | { status: 'connecting' }
  | { status: 'open' }
  | { status: 'reconnecting'; attempt: number }
  | { status: 'ended'; reason: 'service-stopped' | 'extension-unavailable' | 'host-shutdown' };

export type SurfaceClientHandlers = {
  onFrame: (frame: SurfaceFrame) => void;
  onControl: (state: SurfaceControlState) => void;
  onConnection: (state: SurfaceConnectionState) => void;
  onResized?: (size: { width: number; height: number }) => void;
  onClipboard?: (id: string, text: string) => void;
  onError?: (code: string, message: string) => void;
  onViewer?: (viewerId: string) => void;
  onPresented?: (presentation: SurfacePresentation) => void;
  /** Sound while it is on; see `setAudio`. */
  onAudio?: (audio: SurfaceAudioBatch) => void;
  /** `false` when the extension has no sound to send, `true` when it sends again. */
  onAudioState?: (available: boolean) => void;
};

type SurfaceClientDependencies = {
  refreshAuth: () => Promise<string>;
  clearUrlAuthToken: () => void;
  openSocket: (guestId: string) => RelayTunnelWebSocket;
  isPaused: () => boolean;
  onWake: (wake: () => void) => () => void;
};

const SOCKET_OPEN = 1;
const MAX_BACKOFF_MS = 8_000;
const SLOW_BACKOFF_MS = 60_000;
/** Unacknowledged frames the host may send this viewer; the host caps it at 3. */
const FRAMES_IN_FLIGHT = 3;

const defaultDependencies: SurfaceClientDependencies = {
  refreshAuth: refreshRuntimeUrlAuthToken,
  clearUrlAuthToken: clearRuntimeUrlAuthToken,
  openSocket: (guestId) => openRuntimeWebSocket(getRuntimeUrlResolver().websocket(`/api/guests/${guestId}/surface/ws`, { frames: FRAMES_IN_FLIGHT })),
  isPaused: () => document.visibilityState === 'hidden' || isServerOffline(),
  onWake: (wake) => {
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  },
};

export class SurfaceClient {
  private socket: RelayTunnelWebSocket | null = null;
  private pendingFrame: Omit<SurfaceFrame, 'bytes'> | null = null;
  private pendingAudio: Omit<SurfaceAudioBatch, 'bytes'> | null = null;
  /** Kept so a reconnect asks for sound again. */
  private audio = false;
  /** The frame the pane is drawing, until it acknowledges it. */
  private drawingFrame: SurfaceFrame | null = null;
  /** The newest frame that arrived while the pane was drawing. */
  private nextFrame: SurfaceFrame | null = null;
  private lastSize: { width: number; height: number } | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeCleanup: (() => void) | null = null;
  private failures = 0;
  private generation = 0;
  private disposed = false;
  private ended = false;

  constructor(
    private readonly guestId: string,
    private readonly handlers: SurfaceClientHandlers,
    private readonly dependencies: SurfaceClientDependencies = defaultDependencies,
  ) {}

  start(): void {
    this.handlers.onConnection({ status: 'connecting' });
    void this.connect();
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.cancelReconnect();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // already closing
      }
    }
  }

  /** Object identity binds an asynchronous draw to its connection, even if sequences recur. */
  isCurrentFrame(frame: SurfaceFrame): boolean {
    return !this.disposed && !this.ended && this.socket?.readyState === SOCKET_OPEN && frame === this.drawingFrame;
  }

  ack(frame: SurfaceFrame, presented?: boolean): void {
    if (!this.isCurrentFrame(frame)) return;
    const message: Extract<SurfaceViewerMessage, { type: 'ack' }> = { type: 'ack', seq: frame.seq };
    if (presented !== undefined) message.presented = presented;
    this.send(message);
    this.drawingFrame = null;
    const next = this.nextFrame;
    this.nextFrame = null;
    if (next) this.draw(next);
  }

  private draw(frame: SurfaceFrame): void {
    if (this.drawingFrame !== null) {
      this.nextFrame = frame;
      return;
    }
    this.drawingFrame = frame;
    this.handlers.onFrame(frame);
  }

  private resetFrames(): void {
    this.pendingFrame = null;
    this.pendingAudio = null;
    this.drawingFrame = null;
    this.nextFrame = null;
  }

  sendInput(events: SurfaceInputEvent[]): boolean {
    if (events.length === 0) return false;
    return this.send({ type: 'input', events });
  }

  release(): void {
    this.send({ type: 'release' });
  }

  resize(width: number, height: number): void {
    // Kept so a (re)connect can repeat it: a size measured before the socket
    // opens would otherwise be lost until the panel changes size again.
    this.lastSize = { width, height };
    this.send({ type: 'resize', width, height });
  }

  requestClipboard(id: string): void {
    this.send({ type: 'clipboard-read', id });
  }

  /** Sound on or off for this viewer; nothing is sent until it is on. */
  setAudio(enabled: boolean): void {
    this.audio = enabled;
    this.send({ type: 'audio', enabled });
  }

  private send(message: SurfaceViewerMessage): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== SOCKET_OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private async connect(): Promise<void> {
    if (this.disposed || this.ended) return;
    const generation = this.generation;
    try {
      await this.dependencies.refreshAuth();
    } catch {
      this.scheduleReconnect();
      return;
    }
    if (generation !== this.generation || this.disposed) return;

    let socket: RelayTunnelWebSocket;
    try {
      socket = this.dependencies.openSocket(this.guestId);
    } catch {
      this.scheduleReconnect();
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    let opened = false;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      opened = true;
      this.failures = 0;
      this.resetFrames();
      if (this.lastSize) this.send({ type: 'resize', ...this.lastSize });
      if (this.audio) this.send({ type: 'audio', enabled: true });
      this.handlers.onConnection({ status: 'open' });
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      this.handleMessage(event.data);
    };
    socket.onerror = () => {
      // `onclose` follows and decides what to do.
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.resetFrames();
      if (this.disposed || this.ended) return;
      if (!opened) this.dependencies.clearUrlAuthToken();
      this.scheduleReconnect();
    };
  }

  private handleMessage(data: string | ArrayBuffer): void {
    if (data instanceof ArrayBuffer) {
      const audio = this.pendingAudio;
      this.pendingAudio = null;
      if (audio) {
        this.handlers.onAudio?.({ ...audio, bytes: data });
        return;
      }
      const meta = this.pendingFrame;
      this.pendingFrame = null;
      if (!meta) return;
      this.draw({ ...meta, bytes: data });
      return;
    }
    let message: SurfaceHostMessage;
    try {
      const parsed = surfaceHostMessageSchema.safeParse(JSON.parse(data));
      if (!parsed.success) return;
      message = parsed.data;
    } catch {
      return;
    }
    switch (message.type) {
      case 'hello':
        this.handlers.onViewer?.(message.viewerId);
        return;
      case 'audio':
        this.pendingAudio = { codec: message.codec, sampleRate: message.sampleRate, channels: message.channels };
        return;
      case 'audio-state':
        this.handlers.onAudioState?.(message.available);
        return;
      case 'frame':
        this.pendingFrame = {
          seq: message.seq,
          width: message.width,
          height: message.height,
          mime: message.mime,
          agentActive: message.agentActive,
        };
        if (message.title) this.pendingFrame.title = message.title;
        if (message.viewId !== undefined) this.pendingFrame = { ...this.pendingFrame, viewId: message.viewId };
        return;
      case 'presented':
        this.handlers.onPresented?.({ seq: message.seq, viewId: message.viewId });
        return;
      case 'control':
        this.handlers.onControl({ controller: message.controller, mine: message.mine });
        return;
      case 'resized':
        this.handlers.onResized?.({ width: message.width, height: message.height });
        return;
      case 'clipboard':
        this.handlers.onClipboard?.(message.id, message.text);
        return;
      case 'error':
        this.handlers.onError?.(message.code, message.message);
        return;
      case 'ended':
        this.ended = true;
        this.resetFrames();
        this.cancelReconnect();
        this.handlers.onConnection({ status: 'ended', reason: message.reason });
        return;
    }
  }

  retry(): void {
    if (this.disposed) return;
    this.ended = false;
    this.failures = 0;
    this.handlers.onConnection({ status: 'connecting' });
    void this.connect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.disposed || this.ended) return;
    this.failures += 1;
    const delay = this.dependencies.isPaused() ? SLOW_BACKOFF_MS : Math.min(500 * 2 ** Math.min(this.failures - 1, 10), MAX_BACKOFF_MS);
    this.handlers.onConnection({ status: 'reconnecting', attempt: this.failures });
    const wake = () => {
      if (this.dependencies.isPaused()) return;
      this.cancelReconnect();
      void this.connect();
    };
    this.wakeCleanup = this.dependencies.onWake(wake);
    this.reconnectTimer = setTimeout(wake, delay);
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.wakeCleanup?.();
    this.wakeCleanup = null;
  }
}

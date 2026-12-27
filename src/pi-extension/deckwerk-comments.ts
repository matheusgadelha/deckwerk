/**
 * DeckWerk's Pi bridge extension.
 *
 * DeckWerk installs this file into `~/.pi/agent/extensions/` the first time it
 * connects to a Pi session. While a Pi session is open, the extension:
 *
 *   1. announces the live session in `~/.deckwerk/pi-bridge/sessions/` so
 *      DeckWerk can resolve it by id, name or session file;
 *   2. watches `~/.deckwerk/pi-bridge/inbox/<session-id>/` for comment
 *      requests and delivers each one into the conversation with
 *      `pi.sendUserMessage(text, { deliverAs: "followUp" })`, as if typed.
 *
 * It only uses Node built-ins, so the same file runs inside Pi without any
 * DeckWerk dependency. `DECKWERK_PI_BRIDGE_DIR` overrides the bridge folder
 * (used by tests).
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PI_BRIDGE_DIR_ENV = 'DECKWERK_PI_BRIDGE_DIR';

export interface PiBridgeSessionManager {
  getSessionId(): string;
  getSessionFile?(): string | undefined;
  getSessionName?(): string | undefined;
  getCwd?(): string;
}

export interface PiBridgeContext {
  cwd?: string;
  sessionManager: PiBridgeSessionManager;
}

export interface PiBridgeApi {
  on(event: 'session_start' | 'session_shutdown', handler: (event: unknown, ctx: PiBridgeContext) => unknown): void;
  sendUserMessage(content: string, options?: { deliverAs?: 'steer' | 'followUp' }): void;
}

export interface PiBridgeOptions {
  /** Defaults to `DECKWERK_PI_BRIDGE_DIR` or `~/.deckwerk/pi-bridge`. */
  root?: string;
  /** How often the inbox is checked, in milliseconds. */
  pollMs?: number;
}

export function piBridgeRoot(options: PiBridgeOptions = {}): string {
  return options.root
    ?? process.env[PI_BRIDGE_DIR_ENV]
    ?? join(homedir(), '.deckwerk', 'pi-bridge');
}

/** Wire one Pi session to DeckWerk; returns a function that stops listening. */
export function createDeckwerkPiBridge(pi: PiBridgeApi, options: PiBridgeOptions = {}): () => void {
  const root = piBridgeRoot(options);
  const pollMs = options.pollMs ?? 300;
  let stopCurrent: (() => void) | null = null;

  const stop = (): void => {
    stopCurrent?.();
    stopCurrent = null;
  };

  pi.on('session_start', (_event, ctx) => {
    stop();
    const manager = ctx.sessionManager;
    const sessionID = manager.getSessionId();
    const sessionFile = manager.getSessionFile?.() ?? null;
    const name = manager.getSessionName?.() ?? null;
    const cwd = manager.getCwd?.() ?? ctx.cwd ?? process.cwd();
    const sessionsDir = join(root, 'sessions');
    const inboxDir = join(root, 'inbox', sessionID);
    const sentDir = join(inboxDir, 'sent');
    mkdirSync(sessionsDir, { recursive: true });
    mkdirSync(inboxDir, { recursive: true });
    const registryFile = join(sessionsDir, `${encodeURIComponent(sessionID)}.json`);

    const payload = JSON.stringify({
      version: 1,
      sessionID,
      sessionFile,
      name,
      cwd,
      pid: process.pid,
      updatedAt: new Date().toISOString(),
    });
    const registryTemp = `${registryFile}.${process.pid}.tmp`;
    writeFileSync(registryTemp, payload, 'utf8');
    renameSync(registryTemp, registryFile);

    let draining = false;
    const drain = (): void => {
      if (draining) return;
      draining = true;
      try {
        let names: string[];
        try {
          names = readdirSync(inboxDir).filter((entry) => entry.endsWith('.json')).sort();
        } catch {
          return;
        }
        for (const entry of names) {
          const file = join(inboxDir, entry);
          try {
            const request = JSON.parse(readFileSync(file, 'utf8')) as { text?: unknown };
            if (typeof request.text !== 'string' || !request.text.trim()) throw new Error('missing text');
            pi.sendUserMessage(request.text, { deliverAs: 'followUp' });
            mkdirSync(sentDir, { recursive: true });
            renameSync(file, join(sentDir, entry));
          } catch {
            // Keep a bad or undeliverable request out of the inbox so it is
            // not retried forever; the file stays beside it for inspection.
            try {
              renameSync(file, join(inboxDir, `${entry}.failed`));
            } catch {
              // Another process already moved it; nothing more to do.
            }
          }
        }
      } finally {
        draining = false;
      }
    };

    const timer = setInterval(drain, pollMs);
    timer.unref?.();
    const cleanup = (): void => {
      clearInterval(timer);
      try {
        const recorded = JSON.parse(readFileSync(registryFile, 'utf8')) as { pid?: unknown };
        if (recorded.pid === process.pid) rmSync(registryFile, { force: true });
      } catch {
        // Already gone or never written.
      }
    };
    stopCurrent = cleanup;
    // Deliver anything DeckWerk queued while Pi was not open for this session.
    drain();
  });

  pi.on('session_shutdown', () => stop());
  return stop;
}

export default function deckwerkComments(pi: PiBridgeApi): void {
  createDeckwerkPiBridge(pi);
}

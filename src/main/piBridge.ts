import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { AgentLinkStatus } from '@shared/agentLink.js';
import piExtensionSource from '../pi-extension/deckwerk-comments.ts?raw';

/**
 * Pi has no background server like OpenCode, so DeckWerk reaches a running Pi
 * session through a tiny extension (src/pi-extension/deckwerk-comments.ts):
 * the extension announces the live session under `~/.deckwerk/pi-bridge/` and
 * watches that session's inbox. DeckWerk installs the extension into Pi's
 * global extensions folder and drops each comment into the session's inbox.
 */

export const PI_BRIDGE_DIR_ENV = 'DECKWERK_PI_BRIDGE_DIR';
export const PI_EXTENSION_FILE = 'deckwerk-comments.ts';

export interface PiBridgeOptions {
  /** Bridge root; defaults to `DECKWERK_PI_BRIDGE_DIR` or `~/.deckwerk/pi-bridge`. */
  root?: string;
  /** Pi's global extensions folder; defaults to `~/.pi/agent/extensions`. */
  extensionsDir?: string;
}

export interface LivePiSession {
  sessionID: string;
  sessionFile: string | null;
  name: string | null;
  cwd: string | null;
  pid: number;
}

export interface PiConnection {
  provider: 'pi';
  sessionID: string;
  root: string;
  inboxDir: string;
}

export function piBridgeRoot(options: PiBridgeOptions = {}): string {
  return options.root
    ?? process.env[PI_BRIDGE_DIR_ENV]
    ?? join(homedir(), '.deckwerk', 'pi-bridge');
}

export function piExtensionsDir(options: PiBridgeOptions = {}): string {
  return options.extensionsDir ?? join(homedir(), '.pi', 'agent', 'extensions');
}

/**
 * Write the bridge extension into Pi's global extensions folder (atomically,
 * and only when its contents changed). Pi picks up newly added extensions on
 * `/reload` or its next start.
 */
export function installPiExtension(options: PiBridgeOptions = {}): { path: string; changed: boolean } {
  const dir = piExtensionsDir(options);
  const path = join(dir, PI_EXTENSION_FILE);
  mkdirSync(dir, { recursive: true });
  let current = '';
  try {
    current = readFileSync(path, 'utf8');
  } catch {
    // Not installed yet.
  }
  if (current === piExtensionSource) return { path, changed: false };
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, piExtensionSource, 'utf8');
  renameSync(temp, path);
  return { path, changed: true };
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Live Pi sessions whose extension has registered in the bridge folder. */
export function listLivePiSessions(options: PiBridgeOptions = {}): LivePiSession[] {
  const dir = join(piBridgeRoot(options), 'sessions');
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
  const sessions: LivePiSession[] = [];
  for (const name of names) {
    const file = join(dir, name);
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      if (typeof raw.sessionID !== 'string' || !raw.sessionID) throw new Error('sessionID missing');
      if (typeof raw.pid !== 'number' || !isProcessAlive(raw.pid)) {
        rmSync(file, { force: true });
        continue;
      }
      sessions.push({
        sessionID: raw.sessionID,
        sessionFile: typeof raw.sessionFile === 'string' && raw.sessionFile ? raw.sessionFile : null,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : null,
        cwd: typeof raw.cwd === 'string' && raw.cwd ? raw.cwd : null,
        pid: raw.pid,
      });
    } catch {
      // A torn or foreign file; leave it alone and ignore it.
    }
  }
  return sessions;
}

function expandHome(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/')) return join(homedir(), value.slice(2));
  return value;
}

function canonicalPath(value: string): string {
  const expanded = resolve(expandHome(value));
  try {
    return realpathSync(expanded);
  } catch {
    return expanded;
  }
}

function describeSessions(sessions: readonly LivePiSession[]): string {
  return sessions
    .map((session) => `${session.sessionID.slice(0, 8)}${session.name ? ` (“${session.name}”)` : ''}`)
    .join(', ');
}

/**
 * Match a pasted Pi reference — a session id or prefix, a session file path,
 * or a session name — against the currently open Pi sessions.
 */
export function resolveLivePiSession(
  options: PiBridgeOptions,
  query: string,
  extensionPath?: string,
): LivePiSession {
  const raw = query.trim().replace(/^(['"])(.*)\1$/, '$2').replace(/^pi\s*:\s*/i, '').trim();
  const live = listLivePiSessions(options);
  if (live.length === 0) {
    throw new Error(
      'No live Pi session is connected to DeckWerk. '
      + (extensionPath ? `DeckWerk installed its Pi extension at ${extensionPath}; ` : '')
      + 'run /reload in the Pi session you want to use (or start Pi again), then connect here.',
    );
  }
  if (!raw) throw new Error('Paste a Pi session id, session file or session name.');

  const exactId = live.find((session) => session.sessionID === raw);
  if (exactId) return exactId;

  const wantedPath = canonicalPath(raw);
  const exactFile = live.find((session) => session.sessionFile && canonicalPath(session.sessionFile) === wantedPath);
  if (exactFile) return exactFile;

  const lower = raw.toLowerCase();
  const exactName = live.filter((session) => session.name?.toLowerCase() === lower);
  if (exactName.length === 1) return exactName[0]!;
  if (exactName.length > 1) {
    throw new Error(`More than one live Pi session is named “${raw}”. Use its session id or session file instead.`);
  }

  const byPrefix = live.filter((session) => session.sessionID.toLowerCase().startsWith(lower));
  if (byPrefix.length === 1) return byPrefix[0]!;
  if (byPrefix.length > 1) {
    throw new Error(`More than one live Pi session matches “${raw}” (${describeSessions(byPrefix)}). Use its full session id or file.`);
  }

  if (/\.jsonl$/i.test(raw)) {
    const localFile = expandHome(raw);
    if (!existsSync(localFile)) throw new Error(`No Pi session file exists at ${localFile}.`);
    const wantedBase = basename(canonicalPath(localFile));
    const byFile = live.filter((session) => session.sessionFile && basename(session.sessionFile) === wantedBase);
    if (byFile.length === 1) return byFile[0]!;
    throw new Error(
      `The Pi session file ${localFile} is not open in a Pi session running DeckWerk's extension. `
      + `Currently open: ${describeSessions(live)}.`,
    );
  }

  throw new Error(
    `No live Pi session matches “${raw}”. Open Pi sessions: ${describeSessions(live)}. `
    + 'In Pi, run /session to see its session file or id.',
  );
}

export function connectPiSession(
  options: PiBridgeOptions,
  query: string,
): { status: AgentLinkStatus; connection: PiConnection } {
  let extensionPath: string;
  try {
    extensionPath = installPiExtension(options).path;
  } catch (error) {
    throw new Error(`Could not install the DeckWerk Pi extension: ${error instanceof Error ? error.message : String(error)}`);
  }
  const session = resolveLivePiSession(options, query, extensionPath);
  const root = piBridgeRoot(options);
  const inboxDir = join(root, 'inbox', session.sessionID);
  mkdirSync(inboxDir, { recursive: true });
  return {
    status: {
      connected: true,
      provider: 'pi',
      sessionID: session.sessionID,
      ...(session.sessionFile ? { sessionFile: session.sessionFile } : {}),
      title: session.name ?? `Pi session ${session.sessionID.slice(0, 8)}`,
      agent: null,
      directory: session.cwd,
    },
    connection: { provider: 'pi', sessionID: session.sessionID, root, inboxDir },
  };
}

export function sendPiPrompt(connection: PiConnection, text: string): void {
  const live = listLivePiSessions({ root: connection.root });
  if (!live.some((session) => session.sessionID === connection.sessionID)) {
    throw new Error(`The Pi session “${connection.sessionID}” is no longer open. Reconnect in the agent panel.`);
  }
  mkdirSync(connection.inboxDir, { recursive: true });
  const id = `req-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const temp = join(connection.inboxDir, `.${id}.tmp`);
  const file = join(connection.inboxDir, `${id}.json`);
  writeFileSync(temp, JSON.stringify({ id, text, createdAt: new Date().toISOString() }), 'utf8');
  renameSync(temp, file);
}

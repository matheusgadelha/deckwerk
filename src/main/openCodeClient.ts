import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseOpenCodeTarget, type OpenCodeStatus } from '@shared/opencode.js';

/** The local OpenCode background service listens here unless configured otherwise. */
export const DEFAULT_OPENCODE_SERVER_URL = 'http://127.0.0.1:49374';
const REQUEST_TIMEOUT_MS = 12_000;

export interface OpenCodeClientOptions {
  /** Injected by tests; real code uses the process's fetch. */
  fetch?: typeof fetch;
  /** Folder holding OpenCode's `service.json`; defaults to `~/.config/opencode`. */
  configDir?: string;
  defaultServerUrl?: string;
  timeoutMs?: number;
}

interface Connection {
  serverUrl: string;
  sessionID: string;
  password: string;
}

interface SessionInfo {
  title?: unknown;
  agent?: unknown;
  location?: { directory?: unknown };
}

/**
 * Main-process side of the DeckWerk → OpenCode bridge.
 *
 * Only an existing local OpenCode session is targeted: DeckWerk never starts
 * OpenCode, never creates a session, and never stores the connection in a deck
 * file. `connect` checks the session exists, remembers where it is and how to
 * authenticate, and `send` posts one prompt. The password comes from the local
 * OpenCode service file and never leaves the main process.
 */
export class OpenCodeClient {
  private readonly fetchImpl: typeof fetch;
  private readonly configDir: string | undefined;
  private readonly defaultServerUrl: string;
  private readonly timeoutMs: number;
  private connection: Connection | null = null;
  private state: OpenCodeStatus = { connected: false };

  constructor(options: OpenCodeClientOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.configDir = options.configDir;
    this.defaultServerUrl = (options.defaultServerUrl ?? DEFAULT_OPENCODE_SERVER_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  status(): OpenCodeStatus {
    return { ...this.state };
  }

  disconnect(): OpenCodeStatus {
    this.connection = null;
    this.state = { connected: false };
    return this.status();
  }

  async connect(input: string): Promise<OpenCodeStatus> {
    const target = parseOpenCodeTarget(input);
    const serverUrl = (target.serverUrl ?? this.defaultServerUrl).replace(/\/+$/, '');
    const password = await this.password();
    const response = await this.request(
      `${serverUrl}/api/session/${encodeURIComponent(target.sessionID)}`,
      { headers: { accept: 'application/json', authorization: basicAuth(password) } },
      `Could not reach OpenCode at ${serverUrl}. Is OpenCode running?`,
    );
    if (!response.ok) {
      throw new Error(await failureMessage(response, `session “${target.sessionID}”`, serverUrl));
    }
    const body: unknown = await response.json().catch(() => null);
    let info: SessionInfo = {};
    if (body && typeof body === 'object') {
      const record = body as { data?: unknown };
      info = (record.data && typeof record.data === 'object' ? record.data : record) as SessionInfo;
    }
    this.connection = { serverUrl, sessionID: target.sessionID, password };
    this.state = {
      connected: true,
      sessionID: target.sessionID,
      serverUrl,
      title: typeof info.title === 'string' && info.title.trim() ? info.title.trim() : 'Untitled session',
      agent: typeof info.agent === 'string' ? info.agent : null,
      directory: typeof info.location?.directory === 'string' ? info.location.directory : null,
    };
    return this.status();
  }

  async send(text: string): Promise<void> {
    const connection = this.connection;
    if (!connection) throw new Error('Connect an OpenCode session first (Agent… → OpenCode).');
    if (typeof text !== 'string' || !text.trim()) throw new Error('There is nothing to send to OpenCode.');
    const { serverUrl, sessionID, password } = connection;
    const response = await this.request(
      `${serverUrl}/api/session/${encodeURIComponent(sessionID)}/prompt`,
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: basicAuth(password),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text }),
      },
      `Could not reach OpenCode at ${serverUrl}. Is it still running?`,
    );
    if (response.ok) return;
    if (response.status === 404) {
      // The session went away underneath us; make the person reconnect
      // instead of retrying a prompt into nothing.
      this.disconnect();
      throw new Error(
        `OpenCode has no session “${sessionID}” any more (it may have been deleted). Connect again with a current session link.`,
      );
    }
    throw new Error(await failureMessage(response, `session “${sessionID}”`, serverUrl));
  }

  private async request(url: string, init: RequestInit, unreachable: string): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${unreachable} (${reason})`);
    }
  }

  private async password(): Promise<string> {
    const fromEnv = process.env.OPENCODE_PASSWORD;
    if (fromEnv) return fromEnv;
    const configDir = this.configDir
      ?? join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
    const path = join(configDir, 'service.json');
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      throw new Error(`Could not read OpenCode's local service password at ${path}. Start OpenCode first.`);
    }
    try {
      const parsed = JSON.parse(raw) as { password?: unknown };
      if (typeof parsed.password === 'string' && parsed.password) return parsed.password;
    } catch {
      // Reported below with the path, not a JSON parse position.
    }
    throw new Error(`OpenCode's service file at ${path} does not contain a password. Start OpenCode first.`);
  }
}

function basicAuth(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`;
}

async function failureMessage(response: Response, subject: string, serverUrl: string): Promise<string> {
  if (response.status === 401) {
    return `OpenCode at ${serverUrl} rejected the local service password. Restart OpenCode and try again.`;
  }
  if (response.status === 404) {
    return `OpenCode at ${serverUrl} has no ${subject}. Check the session ID and that the link came from this server.`;
  }
  let detail = '';
  try {
    const body = await response.json() as { message?: unknown; error?: unknown };
    const text = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : '';
    if (text) detail = `: ${text}`;
  } catch {
    // Not JSON; the status is all there is.
  }
  return `OpenCode at ${serverUrl} answered ${response.status}${detail}.`;
}

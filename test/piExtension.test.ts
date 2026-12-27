import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDeckwerkPiBridge,
  type PiBridgeApi,
  type PiBridgeContext,
} from '../src/pi-extension/deckwerk-comments.js';

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
});

interface FakePi extends PiBridgeApi {
  handlers: Map<string, (event: unknown, ctx: PiBridgeContext) => unknown>;
  sent: Array<{ content: string; options?: { deliverAs?: 'steer' | 'followUp' } }>;
}

function fakePi(): FakePi {
  const handlers = new Map<string, (event: unknown, ctx: PiBridgeContext) => unknown>();
  const sent: FakePi['sent'] = [];
  return {
    handlers,
    sent,
    on(event, handler) { handlers.set(event, handler); },
    sendUserMessage(content, options) { sent.push({ content, options }); },
  };
}

function context(sessionID: string, name: string | null = 'Caption pass'): PiBridgeContext {
  return {
    cwd: '/home/ada/talks',
    sessionManager: {
      getSessionId: () => sessionID,
      getSessionFile: () => `/home/ada/.pi/agent/sessions/--talk--/${sessionID}.jsonl`,
      getSessionName: () => name ?? undefined,
      getCwd: () => '/home/ada/talks',
    },
  };
}

describe('DeckWerk Pi extension', () => {
  it('registers the live session, delivers queued and new inbox requests, and unregisters on shutdown', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckwerk-pi-ext-test-'));
    stops.push(() => rm(root, { recursive: true, force: true }));
    const sessionID = 'bbbb2222-0000-4000-8000-000000000002';
    const inbox = join(root, 'inbox', sessionID);
    await mkdir(inbox, { recursive: true });
    // A prompt queued before Pi opened this session is delivered on start.
    await writeFile(join(inbox, '001-queued.json'), JSON.stringify({ text: 'from before' }));

    const pi = fakePi();
    const stop = createDeckwerkPiBridge(pi, { root, pollMs: 10 });
    stops.push(async () => stop());

    pi.handlers.get('session_start')!({}, context(sessionID));
    const registry = JSON.parse(await readFile(join(root, 'sessions', `${sessionID}.json`), 'utf8')) as Record<string, unknown>;
    expect(registry).toMatchObject({
      sessionID,
      sessionFile: `/home/ada/.pi/agent/sessions/--talk--/${sessionID}.jsonl`,
      name: 'Caption pass',
      cwd: '/home/ada/talks',
      pid: process.pid,
    });

    await vi.waitFor(() => expect(pi.sent).toEqual([
      { content: 'from before', options: { deliverAs: 'followUp' } },
    ]));
    expect((await readdir(inbox)).filter((entry) => entry.endsWith('.json'))).toEqual([]);
    expect(await readdir(join(inbox, 'sent'))).toContain('001-queued.json');

    // A new request lands as a user message; a bad file is parked as .failed.
    await writeFile(join(inbox, '002-bad.json'), '{not json');
    await writeFile(join(inbox, '003-next.json'), JSON.stringify({ text: 'make this bigger' }));
    await vi.waitFor(() => expect(pi.sent.map((entry) => entry.content)).toEqual(['from before', 'make this bigger']));
    expect(pi.sent[1]).toEqual({ content: 'make this bigger', options: { deliverAs: 'followUp' } });
    expect((await readdir(inbox)).some((entry) => entry === '002-bad.json.failed')).toBe(true);

    pi.handlers.get('session_shutdown')!({}, context(sessionID));
    expect(existsSync(join(root, 'sessions', `${sessionID}.json`))).toBe(false);
    await writeFile(join(inbox, '004-after.json'), JSON.stringify({ text: 'ignored' }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(pi.sent).toHaveLength(2);
  });

  it('stops the previous session when Pi switches sessions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckwerk-pi-ext-switch-'));
    stops.push(() => rm(root, { recursive: true, force: true }));
    const pi = fakePi();
    createDeckwerkPiBridge(pi, { root, pollMs: 10 });

    pi.handlers.get('session_start')!({}, context('session-one', 'One'));
    pi.handlers.get('session_start')!({}, context('session-two', 'Two'));
    expect(existsSync(join(root, 'sessions', 'session-one.json'))).toBe(false);
    expect(existsSync(join(root, 'sessions', 'session-two.json'))).toBe(true);

    const inbox = join(root, 'inbox', 'session-two');
    await writeFile(join(inbox, '010.json'), JSON.stringify({ text: 'to session two' }));
    await vi.waitFor(() => expect(pi.sent.map((entry) => entry.content)).toEqual(['to session two']));
  });
});

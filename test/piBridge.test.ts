import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  installPiExtension,
  listLivePiSessions,
  resolveLivePiSession,
  sendPiPrompt,
  connectPiSession,
} from '../src/main/piBridge.js';

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  stops.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function register(root: string, session: Record<string, unknown>): Promise<void> {
  await mkdir(join(root, 'sessions'), { recursive: true });
  await writeFile(join(root, 'sessions', `${String(session.sessionID)}.json`), JSON.stringify(session));
}

describe('Pi bridge', () => {
  it('installs its extension idempotently into the configured extensions folder', async () => {
    const root = await tempDir('deckwerk-pi-root-');
    const extensionsDir = await tempDir('deckwerk-pi-ext-');
    const first = installPiExtension({ root, extensionsDir });
    expect(first.changed).toBe(true);
    expect(first.path).toBe(join(extensionsDir, 'deckwerk-comments.ts'));
    const source = await readFile(first.path, 'utf8');
    expect(source).toContain('export default function deckwerkComments');
    expect(source).toContain('sendUserMessage');
    const second = installPiExtension({ root, extensionsDir });
    expect(second.changed).toBe(false);
    expect(await readFile(second.path, 'utf8')).toBe(source);
  });

  it('resolves live sessions by id, prefix, name or file, and ignores dead process entries', async () => {
    const root = await tempDir('deckwerk-pi-live-');
    const extensionsDir = await tempDir('deckwerk-pi-ext-');
    await register(root, {
      sessionID: 'aaaa1111-0000-4000-8000-000000000001', sessionFile: null, name: 'First talk',
      cwd: '/home/ada/first', pid: process.pid,
    });
    await register(root, {
      sessionID: 'bbbb2222-0000-4000-8000-000000000002', sessionFile: '/home/ada/.pi/sessions/second.jsonl',
      name: null, cwd: '/home/ada/second', pid: process.pid,
    });
    await register(root, {
      sessionID: 'cccc3333-0000-4000-8000-000000000003', sessionFile: null, name: 'Dead',
      cwd: '/home/ada/dead', pid: 999999999,
    });

    expect(listLivePiSessions({ root }).map((session) => session.sessionID)).toEqual([
      'aaaa1111-0000-4000-8000-000000000001',
      'bbbb2222-0000-4000-8000-000000000002',
    ]);
    expect((await readdir(join(root, 'sessions'))).some((name) => name.includes('cccc3333'))).toBe(false);

    expect(resolveLivePiSession({ root }, 'bbbb2222').sessionID).toBe('bbbb2222-0000-4000-8000-000000000002');
    expect(resolveLivePiSession({ root }, 'First talk').sessionID).toBe('aaaa1111-0000-4000-8000-000000000001');
    expect(resolveLivePiSession({ root }, '/home/ada/.pi/sessions/second.jsonl').sessionID)
      .toBe('bbbb2222-0000-4000-8000-000000000002');
    expect(resolveLivePiSession({ root }, '"bbbb2222-0000-4000-8000-000000000002"').sessionID)
      .toBe('bbbb2222-0000-4000-8000-000000000002');
    expect(() => resolveLivePiSession({ root }, 'nothing-like-this', '/home/ada/.pi/agent/extensions/deckwerk-comments.ts'))
      .toThrow(/No live Pi session matches “nothing-like-this”/);
    expect(() => resolveLivePiSession({ root }, 'aaaa')).not.toThrow();
    expect(() => resolveLivePiSession({ root: join(root, 'empty') }, 'any', '/ext/deckwerk-comments.ts'))
      .toThrow(/No live Pi session is connected to DeckWerk.*\/ext\/deckwerk-comments\.ts/);

    // Two sessions with the same name need a more specific reference.
    await register(root, {
      sessionID: 'dddd4444-0000-4000-8000-000000000004', sessionFile: null, name: 'First talk',
      cwd: '/home/ada/dup', pid: process.pid,
    });
    expect(() => resolveLivePiSession({ root }, 'First talk')).toThrow(/More than one live Pi session is named/);

    const extension = installPiExtension({ root, extensionsDir }).path;
    const { status, connection } = connectPiSession({ root, extensionsDir }, 'bbbb2222');
    expect(existsSync(extension)).toBe(true);
    expect(status).toMatchObject({
      connected: true, provider: 'pi', sessionID: 'bbbb2222-0000-4000-8000-000000000002',
      title: 'Pi session bbbb2222', agent: null, directory: '/home/ada/second',
    });

    sendPiPrompt(connection, 'prompt one');
    sendPiPrompt(connection, 'prompt two');
    const inbox = join(root, 'inbox', 'bbbb2222-0000-4000-8000-000000000002');
    const files = (await readdir(inbox)).filter((name) => name.endsWith('.json')).sort();
    expect(files).toHaveLength(2);
    const texts = await Promise.all(files.map(async (name) => JSON.parse(await readFile(join(inbox, name), 'utf8')).text as string));
    expect(texts).toEqual(['prompt one', 'prompt two']);

    // Once the session is gone, sending explains it instead of queueing forever.
    await rm(join(root, 'sessions', 'bbbb2222-0000-4000-8000-000000000002.json'));
    expect(() => sendPiPrompt(connection, 'too late')).toThrow(/is no longer open/);
  });
});

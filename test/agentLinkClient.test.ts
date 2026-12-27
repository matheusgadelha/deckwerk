import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentLinkClient } from '../src/main/agentLinkClient.js';

interface FakeOpenCode {
  url: string;
  prompts: Array<{ sessionID: string; authorization: string | undefined; body: unknown }>;
  close(): Promise<void>;
}

/** A tiny stand-in for the OpenCode HTTP server: one session, one prompt route. */
async function fakeOpenCode(options: { password?: string; status?: number } = {}): Promise<FakeOpenCode> {
  const password = options.password ?? 'secret';
  const prompts: FakeOpenCode['prompts'] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const auth = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
    if (request.headers.authorization !== auth) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ _tag: 'UnauthorizedError', message: 'Authentication required' }));
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/api/session/ses_test123') {
      if (options.status) {
        response.writeHead(options.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: 'boom' }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        data: {
          id: 'ses_test123',
          title: 'Slide 7 caption pass',
          agent: 'build',
          location: { directory: '/home/ada/talks' },
        },
      }));
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/session/ses_test123/prompt') {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        prompts.push({
          sessionID: 'ses_test123',
          authorization: request.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data: { id: 'msg_1' } }));
      });
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ message: 'not found' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake server has no port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    prompts,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
});

async function configDir(password: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'deckwerk-opencode-'));
  await writeFile(join(dir, 'service.json'), JSON.stringify({ password }), { mode: 0o600 });
  stops.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe('AgentLinkClient', () => {
  it('connects to an existing session from its link and sends a prompt to it', async () => {
    const server = await fakeOpenCode();
    stops.push(() => server.close());
    const client = new AgentLinkClient({ configDir: await configDir('secret') });

    expect(client.status()).toEqual({ connected: false });
    const status = await client.connect(`${server.url}/session/ses_test123`);
    expect(status).toEqual({
      connected: true,
      provider: 'opencode',
      sessionID: 'ses_test123',
      serverUrl: server.url,
      title: 'Slide 7 caption pass',
      agent: 'build',
      directory: '/home/ada/talks',
    });

    await client.send('DeckWerk comment on slide 7 …');
    expect(server.prompts).toEqual([{
      sessionID: 'ses_test123',
      authorization: `Basic ${Buffer.from('opencode:secret').toString('base64')}`,
      body: { text: 'DeckWerk comment on slide 7 …' },
    }]);

    expect(client.disconnect()).toEqual({ connected: false });
    await expect(client.send('again')).rejects.toThrow(/Connect an agent session first/);
    expect(server.prompts).toHaveLength(1);
  });

  it('explains a missing session, a wrong password and an unreachable server', async () => {
    const server = await fakeOpenCode();
    stops.push(() => server.close());
    const client = new AgentLinkClient({ configDir: await configDir('secret') });

    await expect(client.connect(`${server.url}/session/ses_missing`)).rejects.toThrow(
      /has no session “ses_missing”/,
    );

    const wrong = new AgentLinkClient({ configDir: await configDir('not-the-password') });
    await expect(wrong.connect(server.url)).rejects.toThrow(/does not contain an OpenCode session ID/);
    await expect(wrong.connect(`${server.url}/session/ses_test123`)).rejects.toThrow(/rejected the local service password/);
    expect(wrong.status()).toEqual({ connected: false });

    const closed = new AgentLinkClient({ configDir: await configDir('secret'), timeoutMs: 500 });
    await expect(closed.connect('http://127.0.0.1:9/session/ses_test123')).rejects.toThrow(/Could not reach OpenCode/);
  });

  it('reports the server\'s error detail when OpenCode refuses a request', async () => {
    const server = await fakeOpenCode({ status: 500 });
    stops.push(() => server.close());
    const client = new AgentLinkClient({ configDir: await configDir('secret') });
    await expect(client.connect(`${server.url}/session/ses_test123`)).rejects.toThrow(
      /answered 500: boom/,
    );
  });

  it('tells the person when OpenCode has not written a service password', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deckwerk-opencode-empty-'));
    stops.push(() => rm(dir, { recursive: true, force: true }));
    const client = new AgentLinkClient({ configDir: dir });
    await expect(client.connect('ses_test123')).rejects.toThrow(/Could not read OpenCode's local service password/);
  });

  it('falls back to the default local server for a bare session id', async () => {
    const server = await fakeOpenCode();
    stops.push(() => server.close());
    const client = new AgentLinkClient({ configDir: await configDir('secret'), defaultServerUrl: server.url });
    const status = await client.connect('ses_test123');
    expect(status).toMatchObject({ connected: true, sessionID: 'ses_test123', serverUrl: server.url });
  });

  it('connects to a live Pi session through its bridge extension and drops prompts into its inbox', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckwerk-pi-bridge-'));
    const extensionsDir = await mkdtemp(join(tmpdir(), 'deckwerk-pi-ext-'));
    stops.push(() => rm(root, { recursive: true, force: true }));
    stops.push(() => rm(extensionsDir, { recursive: true, force: true }));
    const sessionID = 'e2f0c6d4-1a2b-4c3d-9e8f-1234567890ab';
    await mkdir(join(root, 'sessions'), { recursive: true });
    await writeFile(join(root, 'sessions', `${sessionID}.json`), JSON.stringify({
      version: 1, sessionID, sessionFile: '/home/ada/.pi/agent/sessions/--talk--/t_${sessionID}.jsonl',
      name: 'Slide 7 caption pass', cwd: '/home/ada/talks/remapping', pid: process.pid, updatedAt: new Date().toISOString(),
    }));
    const client = new AgentLinkClient({ root, extensionsDir });

    expect(await client.connect('e2f0c6d4')).toEqual({
      connected: true,
      provider: 'pi',
      sessionID,
      sessionFile: '/home/ada/.pi/agent/sessions/--talk--/t_${sessionID}.jsonl',
      title: 'Slide 7 caption pass',
      agent: null,
      directory: '/home/ada/talks/remapping',
    });
    const installed = await readFile(join(extensionsDir, 'deckwerk-comments.ts'), 'utf8');
    expect(installed).toContain('createDeckwerkPiBridge');
    expect(installed).toContain('sendUserMessage');

    await client.send('DeckWerk comment on slide 7 …');
    const inboxDir = join(root, 'inbox', sessionID);
    const files = (await readdir(inboxDir)).filter((name) => name.endsWith('.json'));
    expect(files).toHaveLength(1);
    const request = JSON.parse(await readFile(join(inboxDir, files[0]!), 'utf8')) as { id: string; text: string };
    expect(request.text).toBe('DeckWerk comment on slide 7 …');
    expect(request.id).toMatch(/^req-/);

    expect(client.disconnect()).toEqual({ connected: false });
    await expect(client.send('again')).rejects.toThrow(/Connect an agent session first/);
  });

  it('matches Pi sessions by name or session file, and explains when none is live', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckwerk-pi-resolve-'));
    const extensionsDir = await mkdtemp(join(tmpdir(), 'deckwerk-pi-ext-'));
    stops.push(() => rm(root, { recursive: true, force: true }));
    stops.push(() => rm(extensionsDir, { recursive: true, force: true }));
    await mkdir(join(root, 'sessions'), { recursive: true });
    const sessionFile = join(root, 'live-session.jsonl');
    const register = (sessionID: string, name: string | null, file: string | null, pid = process.pid) =>
      writeFile(join(root, 'sessions', `${sessionID}.json`), JSON.stringify({
        version: 1, sessionID, sessionFile: file, name, cwd: '/home/ada/talks', pid,
      }));

    const empty = new AgentLinkClient({ root, extensionsDir });
    await expect(empty.connect('some-session')).rejects.toThrow(/No live Pi session is connected to DeckWerk/);
    expect(empty.status()).toEqual({ connected: false });

    await register('aaaa1111-0000-4000-8000-000000000001', 'First talk', null);
    await register('bbbb2222-0000-4000-8000-000000000002', 'Second talk', sessionFile);
    const client = new AgentLinkClient({ root, extensionsDir });
    expect((await client.connect('Second talk')).sessionID).toBe('bbbb2222-0000-4000-8000-000000000002');
    expect((await client.connect(sessionFile)).sessionID).toBe('bbbb2222-0000-4000-8000-000000000002');
    expect((await client.connect('aaaa')).sessionID).toBe('aaaa1111-0000-4000-8000-000000000001');
    await expect(client.connect('talk')).rejects.toThrow(/No live Pi session matches/);

    // A Pi session that quits while connected cannot receive the next prompt.
    await client.connect('bbbb2222');
    await rm(join(root, 'sessions', 'bbbb2222-0000-4000-8000-000000000002.json'), { force: true });
    await expect(client.send('next')).rejects.toThrow(/is no longer open/);
    await expect(client.connect('bbbb2222')).rejects.toThrow(/No live Pi session matches/);

    // A stale registry entry left by a dead process is ignored and cleaned up.
    await register('cccc3333-0000-4000-8000-000000000003', 'Crashed talk', null, 999999999);
    await expect(client.connect('cccc3333')).rejects.toThrow(/No live Pi session matches/);
    expect((await readdir(join(root, 'sessions'))).some((name) => name.includes('cccc3333'))).toBe(false);
  });
});

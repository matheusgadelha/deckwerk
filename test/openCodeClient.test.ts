import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenCodeClient } from '../src/main/openCodeClient.js';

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

describe('OpenCodeClient', () => {
  it('connects to an existing session from its link and sends a prompt to it', async () => {
    const server = await fakeOpenCode();
    stops.push(() => server.close());
    const client = new OpenCodeClient({ configDir: await configDir('secret') });

    expect(client.status()).toEqual({ connected: false });
    const status = await client.connect(`${server.url}/session/ses_test123`);
    expect(status).toEqual({
      connected: true,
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
    await expect(client.send('again')).rejects.toThrow(/Connect an OpenCode session first/);
    expect(server.prompts).toHaveLength(1);
  });

  it('explains a missing session, a wrong password and an unreachable server', async () => {
    const server = await fakeOpenCode();
    stops.push(() => server.close());
    const client = new OpenCodeClient({ configDir: await configDir('secret') });

    await expect(client.connect(`${server.url}/session/ses_missing`)).rejects.toThrow(
      /has no session “ses_missing”/,
    );

    const wrong = new OpenCodeClient({ configDir: await configDir('not-the-password') });
    await expect(wrong.connect(server.url)).rejects.toThrow(/does not contain an OpenCode session ID/);
    await expect(wrong.connect(`${server.url}/session/ses_test123`)).rejects.toThrow(/rejected the local service password/);
    expect(wrong.status()).toEqual({ connected: false });

    const closed = new OpenCodeClient({ configDir: await configDir('secret'), timeoutMs: 500 });
    await expect(closed.connect('http://127.0.0.1:9/session/ses_test123')).rejects.toThrow(/Could not reach OpenCode/);
  });

  it('reports the server\'s error detail when OpenCode refuses a request', async () => {
    const server = await fakeOpenCode({ status: 500 });
    stops.push(() => server.close());
    const client = new OpenCodeClient({ configDir: await configDir('secret') });
    await expect(client.connect(`${server.url}/session/ses_test123`)).rejects.toThrow(
      /answered 500: boom/,
    );
  });

  it('tells the person when OpenCode has not written a service password', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deckwerk-opencode-empty-'));
    stops.push(() => rm(dir, { recursive: true, force: true }));
    const client = new OpenCodeClient({ configDir: dir });
    await expect(client.connect('ses_test123')).rejects.toThrow(/Could not read OpenCode's local service password/);
  });

  it('falls back to the default local server for a bare session id', async () => {
    const server = await fakeOpenCode();
    stops.push(() => server.close());
    const client = new OpenCodeClient({ configDir: await configDir('secret'), defaultServerUrl: server.url });
    const status = await client.connect('ses_test123');
    expect(status).toMatchObject({ connected: true, sessionID: 'ses_test123', serverUrl: server.url });
  });
});

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDeck } from '../src/main/deckStore.js';
import { electronBinary, eventually } from './support/browserSession.js';
import { launchDesktopEditor, type DesktopEditor } from './support/desktopEditorSession.js';

/**
 * The full desktop path: right-click a caption, write "make this bigger",
 * click Send to OpenCode, paste an existing session link into the agent panel
 * that opens, and see the comment arrive as a prompt on that session's server
 * — then as an ordinary DeckWerk comment on the deck. The OpenCode server is a
 * stand-in bound on loopback that speaks the same two routes as the real one.
 */

interface Prompt {
  text: string;
}

async function fakeOpenCode(): Promise<{ url: string; prompts: Prompt[]; close: () => Promise<void> }> {
  const prompts: Prompt[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/api/session/ses_test123') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        data: {
          id: 'ses_test123', title: 'Slide 7 caption pass', agent: 'build',
          location: { directory: '/home/ada/talks' },
        },
      }));
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/session/ses_test123/prompt') {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { text: string };
        prompts.push({ text: body.text });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data: { id: `msg_${prompts.length}` } }));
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

let editor: DesktopEditor | null = null;
const stops: Array<() => Promise<void>> = [];

afterEach(async () => {
  await editor?.close();
  editor = null;
  while (stops.length) await stops.pop()!();
});

describe.skipIf(!electronBinary)('Send to OpenCode from the desktop editor', () => {
  it('opens the agent panel for the session link, then posts the named caption comment to that session', async () => {
    const server = await fakeOpenCode();
    stops.push(() => server.close());
    editor = await launchDesktopEditor('caption', '<p>Figure 3: Phase response of the adjusted signal.</p>');
    const { cdp, deckDir } = editor;
    const caption = '#canvas .slide-layer [data-element-id="caption"]';

    // Right-click the caption → Comment… puts the caret in a new comment on it.
    await cdp.rightClick(caption);
    await cdp.clickByText('#ctx-menu button', 'Comment…');
    await eventually(async () => cdp.evaluate<boolean>(
      `document.querySelector('#comments-popover .cnew textarea') === document.activeElement`,
    ), 'the comment composer did not open on the caption');
    await cdp.typeKeys('make this bigger');

    // With no session connected yet, Send to OpenCode opens the agent panel and
    // focuses the OpenCode field — without closing the comment or losing the draft.
    expect(await cdp.evaluate<boolean>(`Boolean(document.querySelector('#comments-popover .comment-opencode'))`)).toBe(true);
    await cdp.click('#comments-popover .comment-opencode');
    await eventually(async () => cdp.evaluate<boolean>(
      `document.activeElement?.classList.contains('opencode-input')
       && !document.querySelector('#agent-chat-panel')?.hasAttribute('hidden')`,
    ), 'the agent panel did not open with the OpenCode field focused');
    expect(await cdp.evaluate<string>(
      `document.querySelector('#comments-popover .cnew textarea')?.value ?? ''`,
    )).toBe('make this bigger');
    expect(server.prompts).toHaveLength(0);

    // Paste the existing session link into the field and press Enter.
    await cdp.typeKeys(`${server.url}/session/ses_test123`);
    await cdp.key('Enter', 13);
    await eventually(async () => cdp.evaluate<boolean>(
      `document.querySelector('.opencode-session-title')?.textContent === 'Slide 7 caption pass'
       && document.querySelector('.opencode-session-detail')?.textContent === 'build · ses_test123'`,
    ), 'the agent panel did not show the connected session');

    // Click Send to OpenCode in the still-open comment popover.
    await cdp.click('#comments-popover .comment-opencode');
    await eventually(async () => server.prompts.length === 1, 'the prompt did not reach the OpenCode session');
    const prompt = server.prompts[0]!.text;
    expect(prompt).toContain('DeckWerk comment on slide 1 “Slide 1” in the deck “Mode focus durability”.');
    expect(prompt).toContain('Object: Figure 3: Phase response of the adjusted signal. (text; id caption; box 1640×500 at 140,150; classes role-body).');
    expect(prompt).toContain('Text: “Figure 3: Phase response of the adjusted signal.”');
    expect(prompt).toContain(`Deck folder: ${deckDir}`);
    expect(prompt).toContain('New comment (act on this):\nmake this bigger');

    // The comment is now an ordinary DeckWerk comment and survives a save.
    await eventually(async () => cdp.evaluate<boolean>(
      `document.querySelector('#comments-popover .comments-note')?.textContent === 'Sent to OpenCode.'
       && (document.querySelector('#comments-popover .cthread .comment-text')?.textContent === 'make this bigger')`,
    ), 'the sent comment did not appear in the thread');
    await eventually(async () => {
      const saved = await loadDeck(deckDir);
      return (saved.slides[0]?.elements[0]?.comments ?? []).map((comment) => comment.text).join('|');
    }, 'the comment did not reach deck.json', (text) => text === 'make this bigger');
    expect(await cdp.evaluate<string>(`document.querySelector('#comments-popover .cnew textarea')?.value ?? ''`)).toBe('');
  }, 120_000);
});

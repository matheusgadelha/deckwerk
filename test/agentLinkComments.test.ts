// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyDeck, parseDeck } from '../src/shared/deck.js';
import { EditorStore } from '../src/renderer/editor/store.js';
import { closeCommentsPopover, openComments } from '../src/renderer/editor/comments.js';
import {
  connectAgentLink,
  installAgentLink,
  setAgentLinkConnectRequest,
  type AgentLinkRendererApi,
} from '../src/renderer/editor/agentLinkSession.js';
import type { AgentLinkStatus } from '../src/shared/agentLink.js';

function deck() {
  return parseDeck({
    ...emptyDeck('Spectral remapping'),
    slides: [
      {
        id: 'slide-7',
        name: 'Frequency adjustment',
        elements: [{
          id: 'el-caption', type: 'text', x: 120, y: 930, w: 520, h: 44,
          html: '<p>Figure 3: Phase response of the adjusted signal.</p>',
          class: ['role-caption'], style: { 'font-size': '22px' },
        }],
      },
    ],
  });
}

function fakeApi(send: (text: string) => Promise<void>) {
  let status: AgentLinkStatus = { connected: false };
  const listeners = new Set<(value: AgentLinkStatus) => void>();
  const api: AgentLinkRendererApi = {
    status: vi.fn(async () => status),
    connect: vi.fn(async (_input: string) => {
      status = {
        connected: true, provider: 'opencode', sessionID: 'ses_test123', serverUrl: 'http://127.0.0.1:49374',
        title: 'Caption pass', agent: 'build', directory: '/home/ada/talks',
      };
      for (const listener of listeners) listener(status);
      return status;
    }),
    disconnect: vi.fn(async () => {
      status = { connected: false };
      for (const listener of listeners) listener(status);
      return status;
    }),
    send: vi.fn(send),
  };
  return { api, status: () => status, setStatus: (next: AgentLinkStatus) => {
    status = next;
    for (const listener of listeners) listener(status);
  } };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function openCaptionComment(store: EditorStore): HTMLElement {
  openComments({
    store, slideId: 'slide-7', elementId: 'el-caption',
    anchor: { x: 40, y: 40 }, compose: true,
  });
  const popover = document.querySelector<HTMLElement>('#comments-popover')!;
  expect(popover).not.toBeNull();
  return popover;
}

function typeComment(popover: HTMLElement, text: string): HTMLTextAreaElement {
  const box = popover.querySelector<HTMLTextAreaElement>('.cnew textarea')!;
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  return box;
}

afterEach(() => {
  closeCommentsPopover();
  setAgentLinkConnectRequest(null);
  document.body.replaceChildren();
});

describe('Send to agent from a caption comment', () => {
  it('sends the named caption and comment to the connected session, then posts the comment', async () => {
    const sent: string[] = [];
    const fake = fakeApi(async (text) => { sent.push(text); });
    installAgentLink(fake.api);
    await flush();
    await connectAgentLink('ses_test123');

    const store = new EditorStore(deck(), '/home/ada/talks/remapping');
    const popover = openCaptionComment(store);
    const box = typeComment(popover, 'make this bigger');
    const button = popover.querySelector<HTMLButtonElement>('.comment-send-agent')!;
    expect(button.textContent).toBe('Send to agent');
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button.title).toBe('Post this comment and send it to the connected agent session');

    button.click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toContain('DeckWerk comment on slide 1 “Frequency adjustment” in the deck “Spectral remapping”.');
    expect(sent[0]).toContain('Object: Figure 3: Phase response of the adjusted signal. (text; id el-caption; box 520×44 at 120,930; classes role-caption; style font-size: 22px).');
    expect(sent[0]).toContain('Text: “Figure 3: Phase response of the adjusted signal.”');
    expect(sent[0]).toContain('Deck folder: /home/ada/talks/remapping');
    expect(sent[0]).toContain('New comment (act on this):\nmake this bigger');

    await vi.waitFor(() => {
      const comments = store.get().deck.slides[0].elements[0].comments ?? [];
      expect(comments).toHaveLength(1);
      expect(comments[0]).toMatchObject({ text: 'make this bigger', resolved: false });
    });
    expect(box.value).toBe('');
    const note = popover.querySelector<HTMLElement>('.comments-note')!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe('Sent to agent.');
  });

  it('keeps the draft and explains when sending fails, and opens the session field when disconnected', async () => {
    let fail = true;
    const fake = fakeApi(async () => {
      if (fail) throw new Error('Could not reach OpenCode at http://127.0.0.1:49374. Is it still running?');
    });
    installAgentLink(fake.api);
    await flush();

    const store = new EditorStore(deck(), '/home/ada/talks/remapping');
    const popover = openCaptionComment(store);
    const box = typeComment(popover, 'make this bigger');
    const button = popover.querySelector<HTMLButtonElement>('.comment-send-agent')!;

    // Connected is false here: clicking asks the editor to open the agent panel
    // and points at the agent session field without losing the draft or posting.
    const requestConnect = vi.fn();
    setAgentLinkConnectRequest(requestConnect);
    button.click();
    await flush();
    expect(requestConnect).toHaveBeenCalledTimes(1);
    expect(fake.api.send).not.toHaveBeenCalled();
    expect(box.value).toBe('make this bigger');
    expect(store.get().deck.slides[0].elements[0].comments ?? []).toHaveLength(0);
    expect(popover.querySelector<HTMLElement>('.comments-note')!.textContent).toContain('Paste an agent session link');

    await connectAgentLink('ses_test123');
    button.click();
    await vi.waitFor(() => expect(fake.api.send).toHaveBeenCalledTimes(1));
    const note = popover.querySelector<HTMLElement>('.comments-note')!;
    await vi.waitFor(() => expect(note.textContent).toContain('Could not reach OpenCode'));
    expect(note.dataset.kind).toBe('error');
    expect(box.value).toBe('make this bigger');
    expect(store.get().deck.slides[0].elements[0].comments ?? []).toHaveLength(0);

    fail = false;
    const retry = popover.querySelector<HTMLButtonElement>('.comment-send-agent')!;
    retry.click();
    await vi.waitFor(() => expect(store.get().deck.slides[0].elements[0].comments ?? []).toHaveLength(1));
    expect(store.get().deck.slides[0].elements[0].comments?.[0].text).toBe('make this bigger');
  });

  it('offers the same action when replying, naming the earlier thread', async () => {
    const sent: string[] = [];
    const fake = fakeApi(async (text) => { sent.push(text); });
    installAgentLink(fake.api);
    await flush();
    await connectAgentLink('ses_test123');

    const initial = deck();
    initial.slides[0].elements[0].comments = [{
      id: 'comment-root', author: 'Ada', text: 'make this bigger', ts: '2026-12-27T10:00:00.000Z', resolved: false,
    }];
    const store = new EditorStore(initial, '/home/ada/talks/remapping');
    const popover = openCaptionComment(store);
    const replyBox = popover.querySelector<HTMLTextAreaElement>('.cthread .creply textarea')!;
    replyBox.value = 'also make it italic';
    replyBox.dispatchEvent(new Event('input', { bubbles: true }));
    const button = popover.querySelector<HTMLButtonElement>('.cthread .creply .comment-send-agent')!;
    expect(button.hidden).toBe(false);
    button.click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toContain('Thread so far:\n- Ada: make this bigger');
    expect(sent[0]).toContain('New comment (act on this):\nalso make it italic');
    await vi.waitFor(() => {
      const comments = store.get().deck.slides[0].elements[0].comments ?? [];
      expect(comments).toHaveLength(2);
      expect(comments[1]).toMatchObject({ text: 'also make it italic', parentId: 'comment-root' });
    });
  });
});

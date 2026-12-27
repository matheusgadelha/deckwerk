// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { AgentLinkCard, type AgentLinkCardDeps } from '../src/renderer/editor/agentLinkCard.js';
import type { AgentLinkStatus } from '../src/shared/agentLink.js';

function setup(initial: AgentLinkStatus = { connected: false }) {
  let status = initial;
  const listeners = new Set<(value: AgentLinkStatus) => void>();
  const publish = (next: AgentLinkStatus) => {
    status = next;
    for (const listener of listeners) listener(status);
  };
  const deps: AgentLinkCardDeps = {
    status: () => status,
    connect: vi.fn(async (input: string) => {
      if (input === 'bad') throw new Error('OpenCode has no session “bad”.');
      if (input.startsWith('pi')) {
        publish({
          connected: true,
          provider: 'pi',
          sessionID: 'bbbb2222-0000-4000-8000-000000000002',
          title: 'Second talk',
          agent: null,
          directory: '/home/ada/talks',
        });
        return status;
      }
      publish({
        connected: true,
        provider: 'opencode',
        sessionID: 'ses_test123',
        serverUrl: 'http://127.0.0.1:49374',
        title: 'Slide 7 caption pass',
        agent: 'build',
        directory: '/home/ada/talks',
      });
      return status;
    }),
    disconnect: vi.fn(async () => {
      publish({ connected: false });
      return status;
    }),
    onStatus: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const card = new AgentLinkCard(deps);
  return { card, deps, publish };
}

describe('agent session card', () => {
  it('connects from an icon button with a tooltip and shows OpenCode and Pi sessions', async () => {
    const { card, deps } = setup();
    document.body.append(card.element);
    const input = card.element.querySelector<HTMLInputElement>('.agent-link-input')!;
    const form = card.element.querySelector<HTMLElement>('.agent-link-form')!;
    const connect = card.element.querySelector<HTMLButtonElement>('.agent-link-connect')!;
    expect(form.hidden).toBe(false);
    expect(card.element.querySelector<HTMLElement>('.agent-link-status')!.hidden).toBe(true);
    expect(connect.textContent?.trim()).toBe('');
    expect(connect.title).toBe('Connect to this agent session');
    expect(connect.getAttribute('aria-label')).toBe('Connect to this agent session');
    expect(connect.querySelector('svg')).not.toBeNull();

    input.value = 'http://127.0.0.1:49374/session/ses_test123';
    connect.click();
    await vi.waitFor(() => expect(deps.connect).toHaveBeenCalledWith('http://127.0.0.1:49374/session/ses_test123'));
    await vi.waitFor(() => expect(form.hidden).toBe(true));
    const status = card.element.querySelector<HTMLElement>('.agent-link-status')!;
    expect(status.hidden).toBe(false);
    expect(status.textContent).toContain('Slide 7 caption pass');
    expect(status.textContent).toContain('OpenCode · build · ses_test123');
    expect(input.value).toBe('');
    card.element.remove();
  });

  it('shows a Pi session without the OpenCode agent name', async () => {
    const { card } = setup();
    const input = card.element.querySelector<HTMLInputElement>('.agent-link-input')!;
    input.value = 'pi:bbbb2222';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() => expect(card.element.querySelector<HTMLElement>('.agent-link-form')!.hidden).toBe(true));
    expect(card.element.querySelector<HTMLElement>('.agent-link-session-title')!.textContent).toBe('Second talk');
    expect(card.element.querySelector<HTMLElement>('.agent-link-session-detail')!.textContent)
      .toBe('Pi · bbbb2222-0000-4000-8000-000000000002');
  });

  it('shows the reason when connecting fails, and disconnects from an icon button', async () => {
    const { card, deps } = setup();
    const input = card.element.querySelector<HTMLInputElement>('.agent-link-input')!;
    const connect = card.element.querySelector<HTMLButtonElement>('.agent-link-connect')!;
    const error = card.element.querySelector<HTMLElement>('.agent-link-error')!;

    input.value = 'bad';
    connect.click();
    await vi.waitFor(() => expect(error.textContent).toContain('OpenCode has no session “bad”.'));
    expect(error.hidden).toBe(false);
    expect(card.element.querySelector<HTMLElement>('.agent-link-form')!.hidden).toBe(false);

    input.value = 'ses_test123';
    connect.click();
    await vi.waitFor(() => expect(card.element.querySelector<HTMLElement>('.agent-link-form')!.hidden).toBe(true));
    expect(error.hidden).toBe(true);

    const disconnect = card.element.querySelector<HTMLButtonElement>('.agent-link-disconnect')!;
    expect(disconnect.textContent?.trim()).toBe('');
    expect(disconnect.title).toBe('Disconnect from this agent session');
    expect(disconnect.getAttribute('aria-label')).toBe('Disconnect from this agent session');
    disconnect.click();
    await vi.waitFor(() => expect(deps.disconnect).toHaveBeenCalled());
    await vi.waitFor(() => expect(card.element.querySelector<HTMLElement>('.agent-link-form')!.hidden).toBe(false));
    expect(card.element.querySelector<HTMLElement>('.agent-link-status')!.hidden).toBe(true);
  });

  it('explains an empty field instead of connecting, and focuses the input on request', async () => {
    const { card, deps } = setup();
    document.body.append(card.element);
    card.element.querySelector<HTMLButtonElement>('.agent-link-connect')!.click();
    await vi.waitFor(() => expect(card.element.querySelector<HTMLElement>('.agent-link-error')!.textContent).toContain('Paste an OpenCode session link or id'));
    expect(deps.connect).not.toHaveBeenCalled();

    card.element.querySelector<HTMLInputElement>('.agent-link-input')!.value = 'ses_abc123';
    card.focus();
    const input = card.element.querySelector<HTMLInputElement>('.agent-link-input')!;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('ses_abc123'.length);
    card.element.remove();
  });
});

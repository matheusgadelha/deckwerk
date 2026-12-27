// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { OpenCodeCard, type OpenCodeCardDeps } from '../src/renderer/editor/openCodeCard.js';
import type { OpenCodeStatus } from '../src/shared/opencode.js';

function setup(initial: OpenCodeStatus = { connected: false }) {
  let status = initial;
  const listeners = new Set<(value: OpenCodeStatus) => void>();
  const publish = (next: OpenCodeStatus) => {
    status = next;
    for (const listener of listeners) listener(status);
  };
  const deps: OpenCodeCardDeps = {
    status: () => status,
    connect: vi.fn(async (input: string) => {
      if (input === 'bad') throw new Error('OpenCode has no session “bad”.');
      publish({
        connected: true,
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
  const card = new OpenCodeCard(deps);
  return { card, deps, publish };
}

describe('OpenCode session card', () => {
  it('offers a field for an existing session link and connects on Enter', async () => {
    const { card, deps } = setup();
    document.body.append(card.element);
    const input = card.element.querySelector<HTMLInputElement>('.opencode-input')!;
    const form = card.element.querySelector<HTMLElement>('.opencode-form')!;
    expect(form.hidden).toBe(false);
    expect(card.element.querySelector<HTMLElement>('.opencode-status')!.hidden).toBe(true);

    input.value = 'http://127.0.0.1:49374/session/ses_test123';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() => expect(deps.connect).toHaveBeenCalledWith('http://127.0.0.1:49374/session/ses_test123'));
    await vi.waitFor(() => expect(form.hidden).toBe(true));
    const status = card.element.querySelector<HTMLElement>('.opencode-status')!;
    expect(status.hidden).toBe(false);
    expect(status.textContent).toContain('Slide 7 caption pass');
    expect(status.textContent).toContain('build · ses_test123');
    expect(input.value).toBe('');
    card.element.remove();
  });

  it('shows the reason when connecting fails, and disconnects again', async () => {
    const { card, deps } = setup();
    const input = card.element.querySelector<HTMLInputElement>('.opencode-input')!;
    const connect = card.element.querySelector<HTMLButtonElement>('.opencode-connect')!;
    const error = card.element.querySelector<HTMLElement>('.opencode-error')!;

    input.value = 'bad';
    connect.click();
    await vi.waitFor(() => expect(error.textContent).toContain('OpenCode has no session “bad”.'));
    expect(error.hidden).toBe(false);
    expect(card.element.querySelector<HTMLElement>('.opencode-form')!.hidden).toBe(false);

    input.value = 'ses_test123';
    connect.click();
    await vi.waitFor(() => expect(card.element.querySelector<HTMLElement>('.opencode-form')!.hidden).toBe(true));
    expect(error.hidden).toBe(true);

    card.element.querySelector<HTMLButtonElement>('.opencode-disconnect')!.click();
    await vi.waitFor(() => expect(deps.disconnect).toHaveBeenCalled());
    await vi.waitFor(() => expect(card.element.querySelector<HTMLElement>('.opencode-form')!.hidden).toBe(false));
    expect(card.element.querySelector<HTMLElement>('.opencode-status')!.hidden).toBe(true);
  });

  it('explains an empty field instead of connecting, and focuses the input on request', async () => {
    const { card, deps } = setup();
    document.body.append(card.element);
    card.element.querySelector<HTMLButtonElement>('.opencode-connect')!.click();
    await vi.waitFor(() => expect(card.element.querySelector<HTMLElement>('.opencode-error')!.textContent).toContain('Paste an OpenCode session link'));
    expect(deps.connect).not.toHaveBeenCalled();

    card.element.querySelector<HTMLInputElement>('.opencode-input')!.value = 'ses_abc123';
    card.focus();
    const input = card.element.querySelector<HTMLInputElement>('.opencode-input')!;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('ses_abc123'.length);
    card.element.remove();
  });
});

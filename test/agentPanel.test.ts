// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { AgentPanel, type AgentPanelApi } from '../src/renderer/editor/agentPanel.js';
import type { AgentPanelState } from '../src/shared/ipc.js';

function state(overrides: Partial<AgentPanelState> = {}): AgentPanelState {
  return {
    deckPath: 'talk', connection: 'unavailable', agentName: null,
    scratchpad: null, busy: false, activity: null, messages: [], error: null, ...overrides,
  };
}

function api(initial: AgentPanelState): AgentPanelApi & { publish: (next: AgentPanelState) => void } {
  const listeners = new Set<(value: AgentPanelState) => void>();
  return {
    getState: vi.fn(async () => initial),
    onState: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    publish: (next) => { for (const listener of listeners) listener(next); },
  };
}

describe('filesystem agent panel', () => {
  it('onboards an existing agent without chat, account, or model controls', async () => {
    const transport = api(state());
    const panel = new AgentPanel({
      api: transport, currentDeckPath: () => 'talk', connectCommand: 'Connect to my DeckWerk presentation',
    });
    panel.show();
    await Promise.resolve();
    expect(panel.element.textContent).toContain('Paste this prompt into your agent');
    expect(panel.element.textContent).toContain('Connect to my DeckWerk presentation');
    expect(panel.element.querySelector('textarea')).toBeNull();
    expect(panel.element.textContent).not.toContain('Sign in');
    expect(panel.element.textContent).not.toContain('Model');
  });

  it('copies the prompt and opens the panel in one click', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const panel = new AgentPanel({
      api: api(state()), currentDeckPath: () => 'talk', connectCommand: 'first prompt',
    });
    panel.setConnectCommand('Connect to “Talk”');
    await expect(panel.copyConnectCommand()).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('Connect to “Talk”');
    expect(panel.element.hidden).toBe(false);
    const copy = panel.element.querySelector<HTMLButtonElement>('.agent-chat-connect-copy')!;
    expect(copy.textContent?.trim()).toBe('');
    expect(copy.querySelector('svg')).not.toBeNull();
    expect(copy.dataset.copied).toBe('true');
    expect(copy.title).toBe('Copied');
    expect(copy.getAttribute('aria-label')).toBe('Copied');
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('hands a local deck root directly to an agent without a connection API', () => {
    const panel = new AgentPanel({
      currentDeckPath: () => '/talk', connectCommand: '/talk', mode: 'local',
    });
    panel.show();
    expect(panel.element.textContent).toContain('/talk');
    expect(panel.element.textContent).toContain('Open your agent here');
    expect(panel.element.textContent).not.toContain('AGENTS.md');
    expect(panel.element.textContent).not.toContain('server');
    expect(panel.element.textContent).not.toContain('mirror');
    expect(panel.element.textContent).not.toContain('Waiting for your agent');
    expect(panel.element.textContent).not.toContain('Connection and editing activity');
    expect(panel.element.querySelectorAll(':scope > *')).toHaveLength(2);
    expect(panel.element.querySelector(':scope > .agent-chat-header')).not.toBeNull();
    expect(panel.element.querySelector(':scope > .agent-chat-connect')).not.toBeNull();
    expect(panel.element.querySelector<HTMLElement>('.agent-chat-status')!.hidden).toBe(true);
    expect(panel.element.querySelector('.panel-resize-handle')).toBeNull();

    // The panel closes from its icon button, which explains itself on hover.
    const close = panel.element.querySelector<HTMLButtonElement>('.agent-chat-close')!;
    expect(close.textContent?.trim()).toBe('');
    expect(close.title).toBe('Close agent panel');
    expect(close.getAttribute('aria-label')).toBe('Close agent panel');
    expect(close.querySelector('svg')).not.toBeNull();
    close.click();
    expect(panel.element.hidden).toBe(true);
  });

  it('uses icon buttons with tooltips for copy, end session, and scratchpad controls', () => {
    const closed = vi.fn();
    const transport = api(state());
    for (const node of document.querySelectorAll('.agent-scratchpad-panel')) node.remove();
    const panel = new AgentPanel({
      api: transport, currentDeckPath: () => 'talk', connectCommand: 'slide-agent connect session', onClose: closed,
    });
    const copy = panel.element.querySelector<HTMLButtonElement>('.agent-chat-connect-copy')!;
    expect(copy.title).toBe('Copy prompt');
    expect(copy.textContent?.trim()).toBe('');
    const close = panel.element.querySelector<HTMLButtonElement>('.agent-chat-close')!;
    expect(close.title).toBe('Close agent panel');
    const end = panel.element.querySelector<HTMLButtonElement>('.agent-chat-end')!;
    expect(end.title).toBe('End session');
    expect(end.textContent?.trim()).toBe('');
    end.click();
    expect(closed).toHaveBeenCalledTimes(1);

    transport.publish(state({
      connection: 'ready',
      scratchpad: {
        draftId: 'd1', slideCount: 2, sourceUrl: '/draft/source', importedUrl: '/draft/imported',
        comparisonUrl: '/draft/compare', sourceContactSheetUrl: '/draft/source.png',
        importedContactSheetUrl: '/draft/imported.png', sourceLabel: 'Source · Slide 1',
      },
    }));
    const toggle = panel.element.querySelector<HTMLButtonElement>('.agent-scratchpad-toggle')!;
    expect(toggle.textContent?.trim()).toBe('');
    expect(toggle.title).toBe('Show scratchpad');
    const scratchpad = [...document.querySelectorAll<HTMLElement>('.agent-scratchpad-panel')].at(-1)!;
    const titles = [...scratchpad.querySelectorAll<HTMLButtonElement>('header button')].map((button) => ({
      title: button.title, label: button.getAttribute('aria-label'), text: button.textContent?.trim(), icon: Boolean(button.querySelector('svg')),
    }));
    expect(titles.map((entry) => entry.title)).toEqual([
      'Source · Slide 1', 'Imported', 'Slides', 'Contact sheet', 'Close scratchpad',
    ]);
    for (const entry of titles) {
      expect(entry.text).toBe('');
      expect(entry.icon).toBe(true);
      expect(entry.label).toBe(entry.title);
    }
  });

  it('tells its toggle when the panel opens and closes', () => {
    const changes: boolean[] = [];
    const panel = new AgentPanel({
      currentDeckPath: () => '/talk', connectCommand: '/talk', mode: 'local', onOpenChange: (open) => changes.push(open),
    });
    panel.show();
    panel.show();
    panel.hide();
    panel.hide();
    expect(changes).toEqual([true, false]);
  });

  it('shows bridge activity and opens the latest source/import scratchpad', () => {
    const transport = api(state());
    const panel = new AgentPanel({
      api: transport, currentDeckPath: () => 'talk', connectCommand: 'slide-agent connect session',
    });
    transport.publish(state({ connection: 'ready', agentName: 'Codex' }));
    transport.publish(state({
      connection: 'ready', agentName: 'Codex',
      messages: [{ id: 'm1', role: 'assistant', text: 'applied slides: Add interactive chart' }],
      scratchpad: {
        draftId: 'd1', slideCount: 2, sourceUrl: '/draft/source', importedUrl: '/draft/imported',
        comparisonUrl: '/draft/compare', sourceContactSheetUrl: '/draft/source.png',
        importedContactSheetUrl: '/draft/imported.png',
      },
    }));
    expect(panel.element.textContent).toContain('applied slides: Add interactive chart');
    expect(panel.element.textContent).toContain('Scratchpad · 2 slides');
    expect([...document.querySelectorAll<HTMLIFrameElement>('.agent-scratchpad-panel iframe')].at(-1)?.src)
      .toContain('/draft/source?scratchpad=slides');
  });

  it('keeps an old scratchpad closed when the deck is opened, and opens the next new one', () => {
    for (const node of document.querySelectorAll('.agent-scratchpad-panel')) node.remove();
    const transport = api(state());
    const panel = new AgentPanel({
      api: transport, currentDeckPath: () => 'talk', connectCommand: 'slide-agent connect session',
    });
    const draft = (draftId: string) => ({
      draftId, slideCount: 1, sourceUrl: `/draft/${draftId}`, importedUrl: `/draft/${draftId}/imported`,
      comparisonUrl: '', sourceContactSheetUrl: '', importedContactSheetUrl: '',
    });
    const scratchpad = () => document.querySelector<HTMLElement>('.agent-scratchpad-panel')!;
    transport.publish(state({ scratchpad: draft('old') }));
    expect(panel.element.textContent).toContain('Scratchpad · 1 slide');
    expect(scratchpad().hidden).toBe(true);
    transport.publish(state({ scratchpad: draft('old') }));
    expect(scratchpad().hidden).toBe(true);
    transport.publish(state({ scratchpad: draft('new') }));
    expect(scratchpad().hidden).toBe(false);
  });
});

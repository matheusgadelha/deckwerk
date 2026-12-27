import type { OpenCodeStatus } from '@shared/opencode.js';
import {
  connectOpenCode,
  disconnectOpenCode,
  errorText,
  onOpenCodeStatus,
  openCodeStatus,
} from './openCodeSession.js';

export interface OpenCodeCardDeps {
  status(): OpenCodeStatus;
  connect(input: string): Promise<OpenCodeStatus>;
  disconnect(): Promise<OpenCodeStatus>;
  onStatus(listener: (status: OpenCodeStatus) => void): () => void;
}

const liveDeps: OpenCodeCardDeps = {
  status: openCodeStatus,
  connect: connectOpenCode,
  disconnect: disconnectOpenCode,
  onStatus: onOpenCodeStatus,
};

/**
 * The OpenCode section of the desktop agent panel: one field for an existing
 * session's link or ID, connection status, and a way to disconnect. It sits
 * beside the filesystem-agent card and does not replace it.
 */
export class OpenCodeCard {
  readonly element: HTMLElement;
  private readonly deps: OpenCodeCardDeps;
  private readonly form: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly connectButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly summary: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly disconnectButton: HTMLButtonElement;
  private readonly error: HTMLElement;
  private readonly unsubscribe: () => void;
  private busy = false;

  constructor(deps: OpenCodeCardDeps = liveDeps) {
    this.deps = deps;
    const card = document.createElement('section');
    card.className = 'opencode-card';
    card.setAttribute('aria-label', 'OpenCode session');

    const heading = document.createElement('strong');
    heading.className = 'opencode-heading';
    heading.textContent = 'Send comments to OpenCode';
    const hint = document.createElement('p');
    hint.className = 'opencode-hint';
    hint.textContent = 'Paste an OpenCode session link or ID (ses_…). Comments you send from the deck go straight to that conversation.';

    this.form = document.createElement('div');
    this.form.className = 'opencode-form';
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'opencode-input';
    this.input.placeholder = 'ses_… or http://127.0.0.1:49374/…';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.setAttribute('aria-label', 'OpenCode session link or ID');
    this.connectButton = document.createElement('button');
    this.connectButton.type = 'button';
    this.connectButton.className = 'opencode-connect';
    this.connectButton.textContent = 'Connect';
    this.form.append(this.input, this.connectButton);

    this.status = document.createElement('div');
    this.status.className = 'opencode-status';
    this.status.hidden = true;
    const dot = document.createElement('span');
    dot.className = 'opencode-dot';
    const text = document.createElement('div');
    text.className = 'opencode-status-text';
    this.summary = document.createElement('strong');
    this.summary.className = 'opencode-session-title';
    this.detail = document.createElement('span');
    this.detail.className = 'opencode-session-detail';
    text.append(this.summary, this.detail);
    this.disconnectButton = document.createElement('button');
    this.disconnectButton.type = 'button';
    this.disconnectButton.className = 'opencode-disconnect';
    this.disconnectButton.textContent = 'Disconnect';
    this.status.append(dot, text, this.disconnectButton);

    this.error = document.createElement('div');
    this.error.className = 'opencode-error';
    this.error.hidden = true;

    card.append(heading, hint, this.form, this.status, this.error);

    this.input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void this.connect();
      }
    });
    this.connectButton.addEventListener('click', () => void this.connect());
    this.disconnectButton.addEventListener('click', () => void this.disconnect());

    this.element = card;
    this.unsubscribe = deps.onStatus((status) => this.render(status));
    this.render(deps.status());
  }

  /** Put the caret in the session field (the comment popover opens this panel). */
  focus(): void {
    this.element.scrollIntoView?.({ block: 'nearest' });
    this.input.focus();
    this.input.select();
  }

  dispose(): void {
    this.unsubscribe();
  }

  private async connect(): Promise<void> {
    if (this.busy) return;
    const value = this.input.value.trim();
    if (!value) {
      this.showError('Paste an OpenCode session link or ID first.');
      this.input.focus();
      return;
    }
    this.setBusy(true);
    this.showError(null);
    try {
      await this.deps.connect(value);
      this.input.value = '';
    } catch (error) {
      this.showError(errorText(error));
    } finally {
      this.setBusy(false);
    }
  }

  private async disconnect(): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    this.showError(null);
    try {
      await this.deps.disconnect();
    } catch (error) {
      this.showError(errorText(error));
    } finally {
      this.setBusy(false);
    }
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.connectButton.disabled = busy;
    this.disconnectButton.disabled = busy;
    this.input.disabled = busy;
  }

  private showError(message: string | null): void {
    this.error.hidden = !message;
    this.error.textContent = message ?? '';
  }

  private render(status: OpenCodeStatus): void {
    this.form.hidden = status.connected;
    this.status.hidden = !status.connected;
    if (!status.connected) {
      delete this.element.dataset.connected;
      return;
    }
    this.showError(null);
    this.summary.textContent = status.title ?? 'OpenCode session';
    const detail = [status.agent, status.sessionID].filter(Boolean).join(' · ');
    this.detail.textContent = detail;
    const title = [status.title, detail, status.directory ? `Runs in ${status.directory}` : '', status.serverUrl]
      .filter(Boolean)
      .join('\n');
    this.status.title = title;
    this.element.dataset.connected = 'true';
  }
}

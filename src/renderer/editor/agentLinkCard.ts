import type { AgentLinkStatus } from '@shared/agentLink.js';
import { LINK_ICON, UNLINK_ICON, iconButton } from './icons.js';
import {
  agentLinkStatus,
  connectAgentLink,
  disconnectAgentLink,
  errorText,
  onAgentLinkStatus,
} from './agentLinkSession.js';

export interface AgentLinkCardDeps {
  status(): AgentLinkStatus;
  connect(input: string): Promise<AgentLinkStatus>;
  disconnect(): Promise<AgentLinkStatus>;
  onStatus(listener: (status: AgentLinkStatus) => void): () => void;
}

const liveDeps: AgentLinkCardDeps = {
  status: agentLinkStatus,
  connect: connectAgentLink,
  disconnect: disconnectAgentLink,
  onStatus: onAgentLinkStatus,
};

/**
 * The agent-session section of the desktop agent panel: one field for an
 * existing OpenCode or Pi session, connection status, and an icon to
 * disconnect. It sits beside the filesystem-agent card and does not replace it.
 */
export class AgentLinkCard {
  readonly element: HTMLElement;
  private readonly deps: AgentLinkCardDeps;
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

  constructor(deps: AgentLinkCardDeps = liveDeps) {
    this.deps = deps;
    const card = document.createElement('section');
    card.className = 'agent-link-card';
    card.setAttribute('aria-label', 'Send comments to an agent session');

    const heading = document.createElement('strong');
    heading.className = 'agent-link-heading';
    heading.textContent = 'Send comments to an agent';
    const hint = document.createElement('p');
    hint.className = 'agent-link-hint';
    hint.textContent = 'Paste an OpenCode session link or ses_… id, or a Pi session id, name or file.';

    this.form = document.createElement('div');
    this.form.className = 'agent-link-form';
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'agent-link-input';
    this.input.placeholder = 'OpenCode link / ses_… · Pi session';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.setAttribute('aria-label', 'OpenCode session link or id, or Pi session id, name or file');
    this.connectButton = iconButton(
      LINK_ICON,
      'Connect to this agent session',
      () => void this.connect(),
      'ui-icon-button agent-link-connect',
    );
    this.form.append(this.input, this.connectButton);

    this.status = document.createElement('div');
    this.status.className = 'agent-link-status';
    this.status.hidden = true;
    const dot = document.createElement('span');
    dot.className = 'agent-link-dot';
    const text = document.createElement('div');
    text.className = 'agent-link-status-text';
    this.summary = document.createElement('strong');
    this.summary.className = 'agent-link-session-title';
    this.detail = document.createElement('span');
    this.detail.className = 'agent-link-session-detail';
    text.append(this.summary, this.detail);
    this.disconnectButton = iconButton(
      UNLINK_ICON,
      'Disconnect from this agent session',
      () => void this.disconnect(),
      'ui-icon-button agent-link-disconnect',
    );
    this.status.append(dot, text, this.disconnectButton);

    this.error = document.createElement('div');
    this.error.className = 'agent-link-error';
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
      this.showError('Paste an OpenCode session link or id, or a Pi session id or file first.');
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

  private render(status: AgentLinkStatus): void {
    this.form.hidden = status.connected;
    this.status.hidden = !status.connected;
    if (!status.connected) {
      delete this.element.dataset.connected;
      return;
    }
    this.showError(null);
    this.summary.textContent = status.title ?? 'Agent session';
    const provider = status.provider === 'pi' ? 'Pi' : 'OpenCode';
    const detail = [provider, status.agent, status.sessionID].filter(Boolean).join(' · ');
    this.detail.textContent = detail;
    const title = [
      status.title,
      detail,
      status.directory ? `Runs in ${status.directory}` : '',
      status.sessionFile ? `File: ${status.sessionFile}` : '',
      status.serverUrl,
    ]
      .filter(Boolean)
      .join('\n');
    this.status.title = title;
    this.element.dataset.connected = 'true';
  }
}

import type { OpenCodeAnnotation, OpenCodeStatus } from '@shared/opencode.js';
import { formatOpenCodePrompt } from '@shared/opencode.js';

/**
 * Renderer-side face of the OpenCode connection.
 *
 * The main process owns the session and the password; this module only keeps
 * the last status the renderer saw, so the agent panel and the comment
 * popover agree about whether "Send to OpenCode" can send right now. Nothing
 * here is persisted.
 */
export interface OpenCodeRendererApi {
  status(): Promise<OpenCodeStatus>;
  connect(input: string): Promise<OpenCodeStatus>;
  disconnect(): Promise<OpenCodeStatus>;
  /** Sends prompt text to the connected session; rejects with a readable error. */
  send(text: string): Promise<void>;
}

let api: OpenCodeRendererApi | null = null;
let current: OpenCodeStatus = { connected: false };
let connectRequest: (() => void) | null = null;
const listeners = new Set<(status: OpenCodeStatus) => void>();

/** Called once by the desktop editor with the preload bridge. */
export function installOpenCode(rendererApi: OpenCodeRendererApi): void {
  api = rendererApi;
  void refreshOpenCodeStatus().catch(() => {});
}

/** Whether "Send to OpenCode" exists in this window at all (desktop only). */
export function openCodeAvailable(): boolean {
  return api !== null;
}

export function openCodeStatus(): OpenCodeStatus {
  return current;
}

export function onOpenCodeStatus(listener: (status: OpenCodeStatus) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next: OpenCodeStatus): void {
  current = next;
  for (const listener of listeners) listener(current);
}

export async function refreshOpenCodeStatus(): Promise<OpenCodeStatus> {
  if (!api) return current;
  publish(await api.status());
  return current;
}

export async function connectOpenCode(input: string): Promise<OpenCodeStatus> {
  if (!api) throw new Error('OpenCode is only available in the desktop app.');
  publish(await api.connect(input));
  return current;
}

export async function disconnectOpenCode(): Promise<OpenCodeStatus> {
  if (!api) return current;
  publish(await api.disconnect());
  return current;
}

/** Send one annotation as a prompt to the connected OpenCode session. */
export async function sendOpenCodeAnnotation(annotation: OpenCodeAnnotation): Promise<void> {
  if (!api) throw new Error('OpenCode is only available in the desktop app.');
  if (!current.connected) {
    throw new Error('No OpenCode session is connected. Open Agent… and connect one first.');
  }
  await api.send(formatOpenCodePrompt(annotation));
}

/**
 * What the comment popover calls when a person clicks "Send to OpenCode"
 * without a session connected: the editor opens the agent panel and puts the
 * caret in the OpenCode field.
 */
export function setOpenCodeConnectRequest(request: (() => void) | null): void {
  connectRequest = request;
}

export function requestOpenCodeConnect(): void {
  connectRequest?.();
}

/** Turn an Electron ipcRenderer rejection into the sentence the person should read. */
export function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').trim() || 'Something went wrong.';
}

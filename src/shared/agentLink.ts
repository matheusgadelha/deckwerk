/**
 * A small bridge from a DeckWerk comment to an existing agent session running
 * on this computer — an OpenCode session or a Pi session.
 *
 * The person pastes an OpenCode session link (or just its `ses_…` id), or a
 * Pi session id/file into the agent panel; every comment they send from the
 * deck becomes a prompt in that session, with enough context to name the exact
 * slide and object without the person describing it. Nothing is stored in the
 * deck: the connection lives in the main process for as long as the app runs,
 * and the comment itself is an ordinary DeckWerk comment.
 */

export type AgentProvider = 'opencode' | 'pi';

/** Which agent family a pasted session reference names. */
export type ParsedAgentTarget =
  | { provider: 'opencode'; sessionID: string; serverUrl?: string }
  | { provider: 'pi'; query: string };

/** An OpenCode session resolved from a link or bare session id. */
export interface OpenCodeTarget {
  sessionID: string;
  /** Origin of the OpenCode server when the pasted link names one. */
  serverUrl?: string;
}

/** Connection state shown in the agent panel and checked before sending. */
export interface AgentLinkStatus {
  connected: boolean;
  provider?: AgentProvider;
  /** OpenCode session id, or Pi session id. */
  sessionID?: string;
  /** OpenCode server origin, for an OpenCode connection. */
  serverUrl?: string;
  /** Pi session JSONL file, for a Pi connection. */
  sessionFile?: string;
  title?: string;
  agent?: string | null;
  /** Where the session's own tools run — the deck folder, when they agree. */
  directory?: string | null;
}

/** One object a comment hangs on, boiled down to what names it unambiguously. */
export interface AgentAnnotationElement {
  id: string;
  type: string;
  /** The panel's label for the object, e.g. a text box's first line. */
  label: string;
  text?: string;
  box?: { x: number; y: number; w: number; h: number };
  classes?: string[];
  style?: Record<string, string>;
}

export interface AgentAnnotationMessage {
  author: string;
  text: string;
}

/** Everything a comment says about where it lives, ready to become a prompt. */
export interface AgentAnnotation {
  deck: { title: string; dir: string | null };
  slide: { id: string; number: string; name: string };
  element?: AgentAnnotationElement;
  /** Earlier comments in the thread, oldest first; the new one is `comment`. */
  thread: AgentAnnotationMessage[];
  comment: AgentAnnotationMessage;
}

const SESSION_ID = /ses_[A-Za-z0-9]+/;
const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/i;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Read a pasted OpenCode session link, or a bare session id.
 *
 *   ses_d4b00f88effefRW8C9cjCLtkwO
 *   http://127.0.0.1:49374/session/ses_…
 *   http://localhost:4096/?session=ses_…
 *
 * A bare id connects to the default local OpenCode server; a link also names
 * the server it came from. Only loopback servers are accepted: the password
 * DeckWerk reads is the one for the OpenCode on this computer.
 */
export function parseOpenCodeTarget(input: string): OpenCodeTarget {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new Error('Paste an OpenCode session link or its ID (ses_…).');
  const match = raw.match(SESSION_ID);
  if (!match) throw new Error('That does not contain an OpenCode session ID (ses_…). Paste the session link or its ID.');

  let serverUrl: string | undefined;
  const urlText = raw.match(URL_IN_TEXT)?.[0];
  if (urlText) {
    let url: URL;
    try {
      url = new URL(urlText);
    } catch {
      throw new Error('That link is not a valid URL. Paste the OpenCode session link or its ID.');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('Only HTTP OpenCode links are supported.');
    }
    if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
      throw new Error('DeckWerk only connects to an OpenCode server on this computer (localhost / 127.0.0.1).');
    }
    serverUrl = url.origin;
  }
  return { sessionID: match[0], ...(serverUrl ? { serverUrl } : {}) };
}

/**
 * Decide whether a pasted reference targets OpenCode or Pi.
 *
 * OpenCode references are a `ses_…` id or an http(s) link. Pi references are a
 * session file (`.jsonl`), a session id (or prefix) or a session name; prefix
 * one with `pi:` to force Pi. Everything that is neither an OpenCode URL nor
 * carries a `ses_…` id is tried as a Pi session.
 */
export function parseAgentTarget(input: string): ParsedAgentTarget {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new Error('Paste an OpenCode session link or ses_… id, or a Pi session id or file.');
  const forcedPi = /^pi\s*:\s*(.*)$/i.exec(raw);
  if (forcedPi) {
    const query = forcedPi[1]!.trim();
    if (!query) throw new Error('Name a Pi session id or session file after “pi:”.');
    return { provider: 'pi', query };
  }
  if (/^https?:\/\//i.test(raw) || SESSION_ID.test(raw)) {
    return { provider: 'opencode', ...parseOpenCodeTarget(raw) };
  }
  return { provider: 'pi', query: raw };
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function numberText(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function styleText(style: Record<string, string>): string {
  return Object.entries(style)
    .map(([property, value]) => `${property}: ${value}`)
    .join('; ');
}

/**
 * Turn a comment into the prompt an agent receives. The person's own words
 * are the request; the lines above them are the reference they would
 * otherwise have had to type out (slide, object, text, deck folder).
 */
export function formatAgentPrompt(annotation: AgentAnnotation): string {
  const lines: string[] = [];
  const slideName = oneLine(annotation.slide.name);
  const deckTitle = oneLine(annotation.deck.title) || 'Untitled deck';
  lines.push(
    `DeckWerk comment on slide ${annotation.slide.number}${slideName ? ` “${slideName}”` : ''} in the deck “${deckTitle}”.`,
  );

  const element = annotation.element;
  if (element) {
    const facts: string[] = [element.type, `id ${element.id}`];
    if (element.box) {
      const { x, y, w, h } = element.box;
      facts.push(`box ${numberText(w)}×${numberText(h)} at ${numberText(x)},${numberText(y)}`);
    }
    if (element.classes?.length) facts.push(`classes ${element.classes.join(' ')}`);
    if (element.style && Object.keys(element.style).length) facts.push(`style ${styleText(element.style)}`);
    lines.push(`Object: ${oneLine(element.label)} (${facts.join('; ')}).`);
    if (element.text) lines.push(`Text: “${oneLine(element.text)}”`);
  } else {
    lines.push('Target: the slide itself (no particular object).');
  }

  if (annotation.deck.dir) lines.push(`Deck folder: ${annotation.deck.dir}`);

  if (annotation.thread.length > 0) {
    lines.push('', 'Thread so far:');
    for (const message of annotation.thread) {
      const author = oneLine(message.author) || 'Someone';
      lines.push(`- ${author}: ${message.text.trim()}`);
    }
  }

  const comment = annotation.comment.text.trim();
  lines.push('', 'New comment (act on this):', comment, '');
  lines.push(
    'Use the deck\'s own AGENTS.md workflow in the deck folder to inspect and edit the slide (slide-agent / ./deck); '
    + 'do not hand-edit deck.json. If the comment is a question, answer it in this conversation instead.',
  );
  return lines.join('\n');
}

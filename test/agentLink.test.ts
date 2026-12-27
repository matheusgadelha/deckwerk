import { describe, expect, it } from 'vitest';
import {
  formatAgentPrompt,
  parseAgentTarget,
  parseOpenCodeTarget,
  type AgentAnnotation,
} from '../src/shared/agentLink.js';

describe('agent session targets', () => {
  it('routes OpenCode links, ids and Pi references to the right provider', () => {
    expect(parseAgentTarget('ses_abc123')).toEqual({ provider: 'opencode', sessionID: 'ses_abc123' });
    expect(parseAgentTarget('http://127.0.0.1:49374/session/ses_abc123')).toEqual({
      provider: 'opencode', sessionID: 'ses_abc123', serverUrl: 'http://127.0.0.1:49374',
    });
    expect(parseAgentTarget('e2f0c6d4-1a2b-4c3d-9e8f-1234567890ab')).toEqual({
      provider: 'pi', query: 'e2f0c6d4-1a2b-4c3d-9e8f-1234567890ab',
    });
    expect(parseAgentTarget('~/pi/session.jsonl')).toEqual({ provider: 'pi', query: '~/pi/session.jsonl' });
    expect(parseAgentTarget('pi:ses_abc123')).toEqual({ provider: 'pi', query: 'ses_abc123' });
    expect(() => parseAgentTarget('http://127.0.0.1:49374/')).toThrow(/does not contain an OpenCode session ID/);
    expect(() => parseAgentTarget('pi:')).toThrow(/Name a Pi session/);
  });

  it('accepts a bare session id and lets the main process pick the local server', () => {
    expect(parseOpenCodeTarget('ses_d4b00f88effefRW8C9cjCLtkwO')).toEqual({
      sessionID: 'ses_d4b00f88effefRW8C9cjCLtkwO',
    });
    expect(parseOpenCodeTarget('  ses_abc123  ')).toEqual({ sessionID: 'ses_abc123' });
  });

  it('takes the server from a pasted link and the session id from anywhere in it', () => {
    expect(parseOpenCodeTarget('http://127.0.0.1:49374/session/ses_abc123')).toEqual({
      sessionID: 'ses_abc123',
      serverUrl: 'http://127.0.0.1:49374',
    });
    expect(parseOpenCodeTarget('http://localhost:4096/?session=ses_x9')).toEqual({
      sessionID: 'ses_x9',
      serverUrl: 'http://localhost:4096',
    });
    expect(parseOpenCodeTarget('Have a look at http://127.0.0.1:49374/session/ses_abc123 please')).toEqual({
      sessionID: 'ses_abc123',
      serverUrl: 'http://127.0.0.1:49374',
    });
  });

  it('refuses input without a session id and servers that are not on this computer', () => {
    expect(() => parseOpenCodeTarget('')).toThrow(/Paste an OpenCode session/);
    expect(() => parseOpenCodeTarget('http://127.0.0.1:49374/')).toThrow(/does not contain an OpenCode session ID/);
    expect(() => parseOpenCodeTarget('https://example.com/ses_abc123')).toThrow(/on this computer/);
  });
});

describe('agent comment prompts', () => {
  const annotation = (overrides: Partial<AgentAnnotation> = {}): AgentAnnotation => ({
    deck: { title: 'Spectral remapping', dir: '/home/ada/talks/remapping' },
    slide: { id: 'slide-7', number: '7', name: 'Frequency adjustment' },
    element: {
      id: 'el-caption',
      type: 'text',
      label: 'Figure 3: Phase response',
      text: 'Figure 3: Phase response of the adjusted signal.',
      box: { x: 120, y: 930, w: 520, h: 44 },
      classes: ['role-caption'],
      style: { 'font-size': '22px' },
    },
    thread: [],
    comment: { author: 'Ada', text: 'make this bigger' },
    ...overrides,
  });

  it('names the slide, object, text, deck folder and the comment itself', () => {
    const text = formatAgentPrompt(annotation());
    expect(text).toContain('DeckWerk comment on slide 7 “Frequency adjustment” in the deck “Spectral remapping”.');
    expect(text).toContain('Object: Figure 3: Phase response (text; id el-caption; box 520×44 at 120,930; classes role-caption; style font-size: 22px).');
    expect(text).toContain('Text: “Figure 3: Phase response of the adjusted signal.”');
    expect(text).toContain('Deck folder: /home/ada/talks/remapping');
    expect(text).toContain('New comment (act on this):\nmake this bigger');
    expect(text).toContain('AGENTS.md');
    expect(text).not.toContain('Thread so far');
  });

  it('reports a slide-level comment and carries earlier thread messages', () => {
    const { element: _element, ...slideOnly } = annotation({
      thread: [
        { author: 'Ada', text: 'the caption overlaps the chart' },
        { author: 'Bob', text: 'I moved it down' },
      ],
      comment: { author: 'Ada', text: 'make this bigger' },
    });
    const text = formatAgentPrompt(slideOnly);
    expect(text).toContain('Target: the slide itself (no particular object).');
    expect(text).toContain('Thread so far:\n- Ada: the caption overlaps the chart\n- Bob: I moved it down');
    expect(text).toContain('New comment (act on this):\nmake this bigger');
    expect(text).not.toContain('Object:');
  });

  it('leaves out the deck folder when there is none and collapses whitespace in labels', () => {
    const text = formatAgentPrompt(annotation({
      deck: { title: 'Draft', dir: null },
      slide: { id: 's', number: '—', name: '  A   hidden\nslide ' },
      element: { id: 'e', type: 'shape', label: 'rectangle, red' },
      comment: { author: 'Ada', text: 'rotate this' },
    }));
    expect(text).toContain('DeckWerk comment on slide — “A hidden slide” in the deck “Draft”.');
    expect(text).toContain('Object: rectangle, red (shape; id e).');
    expect(text).not.toContain('Deck folder:');
    expect(text).not.toContain('Text:');
  });
});

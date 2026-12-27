// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { emptyDeck, parseDeck, type Comment } from '../src/shared/deck.js';
import { formatOpenCodePrompt } from '../src/shared/opencode.js';
import { buildOpenCodeAnnotation } from '../src/renderer/editor/openCodeContext.js';

function deck() {
  return parseDeck({
    ...emptyDeck('Spectral remapping'),
    slides: [
      { id: 'slide-1', name: 'Intro', elements: [] },
      {
        id: 'slide-7',
        name: 'Frequency adjustment',
        elements: [
          {
            id: 'el-caption', type: 'text', x: 120, y: 930, w: 520, h: 44,
            html: '<p>Figure 3: Phase response of the adjusted signal.</p>',
            class: ['role-caption'], style: { 'font-size': '22px' },
          },
          { id: 'el-shape', type: 'shape', shape: 'rect', x: 10, y: 20, w: 30, h: 40, fill: '#cc2222' },
        ],
      },
    ],
  });
}

const comment = (id: string, text: string, extra: Partial<Comment> = {}): Comment => ({
  id, author: 'Ada', text, ts: '2026-12-27T10:00:00.000Z', resolved: false, ...extra,
});

describe('building an OpenCode annotation from the live editor', () => {
  it('names the slide as the rail numbers it and describes the commented caption', () => {
    const annotation = buildOpenCodeAnnotation({
      deck: deck(),
      deckDir: '/home/ada/talks/remapping',
      slideId: 'slide-7',
      elementId: 'el-caption',
      comment: comment('comment-1', 'make this bigger'),
    });
    expect(annotation).toEqual({
      deck: { title: 'Spectral remapping', dir: '/home/ada/talks/remapping' },
      slide: { id: 'slide-7', number: '2', name: 'Frequency adjustment' },
      element: {
        id: 'el-caption',
        type: 'text',
        label: 'Figure 3: Phase response of the adjusted signal.',
        text: 'Figure 3: Phase response of the adjusted signal.',
        box: { x: 120, y: 930, w: 520, h: 44 },
        classes: ['role-caption'],
        style: { 'font-size': '22px' },
      },
      thread: [],
      comment: { author: 'Ada', text: 'make this bigger' },
    });

    const prompt = formatOpenCodePrompt(annotation);
    expect(prompt).toContain('DeckWerk comment on slide 2 “Frequency adjustment” in the deck “Spectral remapping”.');
    expect(prompt).toContain('id el-caption; box 520×44 at 120,930; classes role-caption; style font-size: 22px');
    expect(prompt).toContain('make this bigger');
  });

  it('includes the earlier thread when sending a reply, and handles shape and slide-level comments', () => {
    const root = comment('comment-1', 'the caption overlaps the chart');
    const reply = comment('comment-2', 'I moved it down', { parentId: 'comment-1' });
    const inThread = buildOpenCodeAnnotation({
      deck: deck(),
      deckDir: '/talk',
      slideId: 'slide-7',
      elementId: 'el-caption',
      thread: [root, reply],
      comment: comment('comment-3', 'make this bigger'),
    });
    expect(inThread.thread).toEqual([
      { author: 'Ada', text: 'the caption overlaps the chart' },
      { author: 'Ada', text: 'I moved it down' },
    ]);
    const prompt = formatOpenCodePrompt(inThread);
    expect(prompt).toContain('Thread so far:\n- Ada: the caption overlaps the chart\n- Ada: I moved it down');
    expect(prompt).toContain('New comment (act on this):\nmake this bigger');

    const shape = buildOpenCodeAnnotation({
      deck: deck(), deckDir: '/talk', slideId: 'slide-7', elementId: 'el-shape',
      comment: comment('comment-4', 'rotate this'),
    });
    expect(shape.element).toMatchObject({ id: 'el-shape', type: 'shape', label: 'rectangle, red' });
    expect(shape.element?.text).toBeUndefined();

    const slide = buildOpenCodeAnnotation({
      deck: deck(), deckDir: null, slideId: 'slide-1', comment: comment('comment-5', 'add a title'),
    });
    expect(slide.element).toBeUndefined();
    expect(slide.slide).toEqual({ id: 'slide-1', number: '1', name: 'Intro' });
    expect(formatOpenCodePrompt(slide)).toContain('Target: the slide itself (no particular object).');
  });

  it('numbers skipped slides the way the rail does and refuses a slide that is gone', () => {
    const skipped = parseDeck({
      ...deck(),
      slides: deck().slides.map((slide) => (slide.id === 'slide-1' ? { ...slide, skipped: true } : slide)),
    });
    const annotation = buildOpenCodeAnnotation({
      deck: skipped, deckDir: '/talk', slideId: 'slide-7', comment: comment('comment-1', 'hi'),
    });
    expect(annotation.slide.number).toBe('1');
    expect(() => buildOpenCodeAnnotation({
      deck: skipped, deckDir: '/talk', slideId: 'gone', comment: comment('comment-1', 'hi'),
    })).toThrow(/no longer in the deck/);
  });
});

import type { Comment, Deck, SlideElement } from '@shared/deck.js';
import { htmlToText, slideTitle } from '@shared/deckDigest.js';
import { slideNumberLabel } from '@shared/slideNumbering.js';
import type { OpenCodeAnnotation, OpenCodeAnnotationElement } from '@shared/opencode.js';
import { describeElement } from './elementLabel.js';

const MAX_ELEMENT_TEXT = 1200;

/**
 * Everything needed to turn one comment into an OpenCode prompt: the deck and
 * folder, the slide as the rail numbers it, the object the comment hangs on,
 * the earlier messages in its thread, and the new comment itself.
 *
 * Read from the live editor store, so the prompt names what is on screen now
 * even when deck.json has not been saved yet.
 */
export interface OpenCodeAnnotationSource {
  deck: Deck;
  deckDir: string | null;
  slideId: string;
  elementId?: string;
  /** Messages already in the thread, oldest first. */
  thread?: readonly Comment[];
  /** The comment being sent (already has its final id and text). */
  comment: Comment;
}

export function buildOpenCodeAnnotation(source: OpenCodeAnnotationSource): OpenCodeAnnotation {
  const { deck, deckDir, slideId, elementId, comment } = source;
  const slideIndex = deck.slides.findIndex((slide) => slide.id === slideId);
  const slide = slideIndex >= 0 ? deck.slides[slideIndex] : undefined;
  if (!slide) throw new Error('The slide this comment belongs to is no longer in the deck.');

  const element = elementId ? slide.elements.find((candidate) => candidate.id === elementId) : undefined;
  return {
    deck: { title: deck.title, dir: deckDir },
    slide: {
      id: slide.id,
      number: slideNumberLabel(deck.slides, slideIndex),
      name: slide.name || slideTitle(slide) || '',
    },
    ...(element ? { element: describeOpenCodeElement(element) } : {}),
    thread: (source.thread ?? []).map((message) => ({ author: message.author, text: message.text })),
    comment: { author: comment.author, text: comment.text },
  };
}

function describeOpenCodeElement(element: SlideElement): OpenCodeAnnotationElement {
  const text = elementText(element);
  const classes = element.class.filter(Boolean);
  const style = Object.fromEntries(Object.entries(element.style ?? {}).filter(([, value]) => typeof value === 'string' && value));
  return {
    id: element.id,
    type: element.type,
    label: describeElement(element),
    ...(text ? { text } : {}),
    box: { x: element.x, y: element.y, w: element.w, h: element.h },
    ...(classes.length ? { classes } : {}),
    ...(Object.keys(style).length ? { style } : {}),
  };
}

function elementText(element: SlideElement): string | undefined {
  if (element.type === 'text') {
    const text = htmlToText(element.html);
    return text ? truncate(text, MAX_ELEMENT_TEXT) : undefined;
  }
  if (element.type === 'code') {
    const code = element.code.replace(/\s+$/, '');
    return code ? truncate(code, MAX_ELEMENT_TEXT) : undefined;
  }
  if (element.type === 'web') return element.title ? `Web page: ${element.title}` : undefined;
  return undefined;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

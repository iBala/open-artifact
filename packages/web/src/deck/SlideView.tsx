/** One slide, drawn at whatever width it is given. Every place that shows a slide uses this. */

import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { SLIDE_H, SLIDE_W, renderSlide, type Deck, type RenderOptions, type Slide } from '@open-artifact/deck';
import { withBase } from '../base-path';
import { imageUrl } from './api';

/** Links in a stranger's deck go through the same "you are leaving" page as links in a doc. */
export const leavingLink = (href: string): string => (/^https?:/i.test(href) ? withBase(`/leaving?to=${encodeURIComponent(href)}`) : href);

export interface SlideViewProps extends Pick<RenderOptions, 'placeholders' | 'hide' | 'number'> {
  deck: Pick<Deck, 'theme' | 'settings'>;
  slide: Slide;
  width: number;
  /** Warn before following links out. */
  guarded?: boolean;
  /** Links do nothing: the slide is a button, or is being edited. */
  inert?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

export const SlideView = memo(function SlideView({ deck, slide, width, guarded, inert, placeholders, hide, number, className = '', style, children }: SlideViewProps) {
  const { theme, settings } = deck;
  const html = useMemo(
    () => renderSlide({ theme, settings }, slide, { image: imageUrl, ...(guarded ? { link: leavingLink } : {}), placeholders: placeholders ?? false, hide: hide ?? null, ...(number ? { number } : {}) }),
    [theme, settings, slide, guarded, placeholders, hide, number],
  );
  const scale = width / SLIDE_W;
  const inner = useMemo(() => ({ __html: html }), [html]);
  return (
    <div className={`oa-deck-slide ${className}`} style={{ width, height: SLIDE_H * scale, ...style }}>
      <div className={inert ? 'oa-deck-scaled is-inert' : 'oa-deck-scaled'} style={{ transform: `scale(${scale})` }} dangerouslySetInnerHTML={inner} />
      {children}
    </div>
  );
});

/** The size of an element's box, kept up to date. */
export function useSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const last = useRef(size);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const read = () => {
      const next = { width: node.clientWidth, height: node.clientHeight };
      if (next.width === last.current.width && next.height === last.current.height) return;
      last.current = next;
      setSize(next);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** The largest slide that fits a box. */
export const fitWidth = (box: { width: number; height: number }): number => Math.max(0, Math.floor(Math.min(box.width, (box.height * SLIDE_W) / SLIDE_H)));

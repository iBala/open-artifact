/** Draws the eye to a block: a link to it was followed, or a comment opened. */
export function flash(element: HTMLElement) {
  element.classList.remove('oa-flash');
  // Restart the animation on a second click.
  void element.offsetWidth;
  element.classList.add('oa-flash');
  window.setTimeout(() => element.classList.remove('oa-flash'), 1600);
}

/**
 * Scrolls to an element on the page and moves focus there, so the jump works
 * from the keyboard too. False when the element is not on the page, which for
 * a turn means its page of the transcript has not been loaded yet.
 */
export function reveal(id: string): boolean {
  const element = document.getElementById(id);
  if (!element) return false;
  element.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  element.focus({ preventScroll: true });
  return true;
}

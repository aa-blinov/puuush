/**
 * Arrows in a group of segments: they walk the buttons and pick, like a
 * radio group.
 *
 * The kit SegmentedControl does not tie the segments together with a roving
 * tab: every segment is a tab stop of its own. The wrapper around the control
 * adds arrow navigation on top, and in RTL the direction is flipped.
 */
export function segmentedArrows(event) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const btns = Array.from(event.currentTarget.querySelectorAll('[role="group"] button'));
  const i = btns.indexOf(document.activeElement);
  if (i === -1) return;
  event.preventDefault();
  const dir = (event.key === 'ArrowRight' ? 1 : -1) * (document.documentElement.dir === 'rtl' ? -1 : 1);
  const next = btns[(i + dir + btns.length) % btns.length];
  if (next) {
    next.focus();
    next.click();
  }
}

/**
 * Стрелки в группе сегментов: ходят по кнопкам и выбирают, как радиогруппа.
 *
 * Кит SegmentedControl не связывает сегменты roving-табом: каждый сегмент —
 * отдельный таб-стоп. Обёртка вокруг контрола добавляет стрелочную
 * навигацию поверх, в RTL направление разворачивается.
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

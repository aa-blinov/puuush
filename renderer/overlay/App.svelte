<script>
  /**
   * The region picker window: shows a screenshot and lets a rectangle be
   * picked.
   */
  import Keys from '../shared/Keys.svelte';
  import { Notice } from '@monos/ui';
  import { setLang, t } from '../shared/i18n.js';

  /** The screenshot and its size in pixels. */
  let shotSrc = '';
  let W = 0;
  let H = 0;
  let ready = false;
  /** The top of the work area: under the menu bar, not at the screen edge. */
  let workTop = 0;
  /** The frame is being moved by keyboard now, not by mouse. */
  let fromKeyboard = false;
  /** Only the window under the cursor has focus: the other screens show the
      same picture, but the keys in them do not work — no pill there. */
  let focused = true;

  /** The selection: start, end and the finished rectangle. */
  let start = null;
  let end = null;
  let box = null;

  /** The error text. Non-empty — the window shows it instead of the picker. */
  let error = '';

  // How many pixels the mouse has to travel for this to count as a drag
  // rather than a click.
  const CLICK_SLOP = 4;

  // Three parameters, not two: clamp(value, 0, W).
  // With a spare 0 in the middle any coordinate collapsed to zero and the
  // frame could not be pulled anywhere.
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(v, hi));
  }

  $: veilVisible = ready && !box;
  $: sizeLabel = box ? computeSize(box, H, workTop) : null;

  /** The size caption: above the frame, under it or inside it — as it fits. */
  function computeSize(rect, height, topEdge) {
    if (!(rect.width > 40 && rect.height > 20)) return null;
    // The caption goes above the frame if there is room there. At the top
    // edge of the work area it goes below the bottom edge of the frame: the
    // hint pill would cover it. If it does not fit below either, it stays
    // inside the frame at the bottom.
    let top = rect.y - 22;
    if (rect.y < topEdge + 26) top = rect.y + rect.height + 6;
    if (top + 20 > height) top = rect.y + rect.height - 26;
    return {
      left: rect.x + rect.width / 2,
      top,
      text: `${Math.round(rect.width)} × ${Math.round(rect.height)}`,
    };
  }

  window.puuush.onFrame(({ dataUrl, width, height, lang: frameLang, workTop: topEdge, focused: isFocused }) => {
    // The window language rides along with the screenshot: the window is
    // open for seconds, and a separate request for the language would
    // arrive later than the first frame.
    if (frameLang) {
      setLang(frameLang);
      document.documentElement.lang = frameLang;
    }
    if (typeof isFocused === 'boolean') focused = isFocused;
    W = width;
    H = height;
    workTop = topEdge || 0;
    shotSrc = dataUrl;
  });

  function onShotLoad() {
    ready = true;
  }

  // A click without a drag = the whole screen. That is easier than dragging
  // a frame across everything, and it works on trackpads without a press.
  function onMouseDown(event) {
    if (event.button !== 0) return;
    fromKeyboard = false;
    // Without this Chromium on Windows starts the native drag of the image:
    // mousemove and mouseup stop arriving, the frame does not grow, and
    // only the space bar worked, which the mouse does not need.
    event.preventDefault();
    start = { x: clamp(event.clientX, 0, W), y: clamp(event.clientY, 0, H) };
    end = { ...start };
    box = { ...start, width: 0, height: 0 };
  }

  // The frame is repainted no more than once per frame: the mouse sends
  // events more often, and a shadow of 9999 px over a fullscreen picture on
  // Windows is expensive, and the queue of repaints made the frame lag
  // behind the cursor.
  let frame = 0;
  function onMouseMove(event) {
    if (!start) return;
    const x = clamp(event.clientX, 0, W);
    const y = clamp(event.clientY, 0, H);
    end = { x, y };
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!start) return;
      box = {
        x: Math.min(start.x, end.x),
        y: Math.min(start.y, end.y),
        width: Math.abs(end.x - start.x),
        height: Math.abs(end.y - start.y),
      };
    });
  }

  function onMouseUp() {
    if (!start) return;
    // A click differs from a drag by how far the mouse moved, not by the
    // size of the frame that came out. The second used to be checked, and a
    // thin selection like 2 by 500 pixels counted as a click: the person
    // was dragging a strip to catch a piece of text and the whole screen
    // flew away with the neighbouring windows.
    const moved = Math.hypot(end.x - start.x, end.y - start.y) >= CLICK_SLOP;
    // The last position of the mouse has to land inside the frame before
    // the release: the frame may not have run yet.
    if (moved) {
      box = {
        x: Math.min(start.x, end.x),
        y: Math.min(start.y, end.y),
        width: Math.abs(end.x - start.x),
        height: Math.abs(end.y - start.y),
      };
    }
    start = null;
    if (!moved) {
      confirm({ x: 0, y: 0, width: W, height: H });
      return;
    }
    // A picked frame — the screenshot is taken right away.
    //
    // Nothing used to happen here: after the drag one had to press Enter
    // as well, and the person released the mouse and waited for a second
    // press. In the interface that read as "the selection did not work".
    //
    // Enter and the space bar stay: they pick a region from the keyboard.
    confirm(box);
  }

  /**
   * A region from the keyboard: the arrows move the frame, Shift+arrows pull
   * the bottom-right corner, Alt+arrows go one pixel at a time. Without a
   * mouse this is the only way to an arbitrary region: Enter and the space
   * bar without one take the whole screen.
   */
  function moveByKeyboard(event) {
    if (!box) {
      const w = Math.max(80, Math.min(480, Math.round(W * 0.6)));
      const h = Math.max(60, Math.min(320, Math.round(H * 0.6)));
      box = {
        x: Math.round((W - w) / 2),
        y: Math.round(workTop + (H - workTop - h) / 2),
        width: w,
        height: h,
      };
    }
    fromKeyboard = true;
    const step = event.altKey ? 1 : 10;
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
    if (event.shiftKey) {
      box = {
        ...box,
        width: clamp(box.width + dx, 8, W - box.x),
        height: clamp(box.height + dy, 8, H - box.y),
      };
    } else {
      box = {
        ...box,
        x: clamp(box.x + dx, 0, W - box.width),
        y: clamp(box.y + dy, workTop, H - box.height),
      };
    }
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      window.puuush.submitRegion(null);
    } else if (event.key.startsWith('Arrow')) {
      event.preventDefault();
      moveByKeyboard(event);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // The frame goes out however thin it is: the person was deliberately
      // dragging to catch a strip of one or two pixels. The same size check
      // as on mouseup used to stand here, and Enter after a thin drag
      // sent the whole screen away with the neighbouring windows.
      confirm(box && box.width && box.height ? box : { x: 0, y: 0, width: W, height: H });
    } else if (event.key === ' ' && !start) {
      event.preventDefault();
      confirm(fromKeyboard && box ? box : { x: 0, y: 0, width: W, height: H });
    }
  }

  function confirm(rect) {
    if (!rect || !rect.width || !rect.height) return;
    window.puuush.submitRegion(rect);
  }

  function onError(event) {
    error = $t('overlay.error', { message: event.message });
  }
</script>

<svelte:window on:mousemove={onMouseMove} on:mouseup={onMouseUp} on:keydown={onKeydown} on:error={onError} on:dragstart|preventDefault />

{#if error}
  <div class="err">
    <Notice tone="danger">
      <p>{error}</p>
      <p class="mt-1">{$t('overlay.errorClose')}</p>
    </Notice>
  </div>
{:else}
  {#if shotSrc}
    <!--
      The screenshot is not an interface element but a backdrop the frame is
      dragged over. The mouse works on it as on a canvas, not as on a button,
      and the keyboard cannot reach it: the region is picked with the Enter
      and Esc keys.
    -->
    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
    <img
      id="shot"
      class="shot"
      src={shotSrc}
      alt=""
      draggable="false"
      role="presentation"
      style="width: {W}px; height: {H}px"
      on:load={onShotLoad}
      on:mousedown={onMouseDown}
    />
  {/if}

  {#if veilVisible}
    <div class="veil"></div>
  {/if}

  {#if box}
    <div
      class="cut"
      style="left: {box.x}px; top: {box.y}px; width: {box.width}px; height: {box.height}px"
    ></div>
  {/if}

  {#if sizeLabel}
    <div class="size" style="left: {sizeLabel.left}px; top: {sizeLabel.top}px">
      {sizeLabel.text}
    </div>
  {/if}

  {#if fromKeyboard && box}
    <div class="sr-only" aria-live="polite">
      {Math.round(box.x)}, {Math.round(box.y)}, {Math.round(box.width)} × {Math.round(box.height)}
    </div>
  {/if}

  {#if focused}
    <div class="hint" style="top: {workTop + 22}px">
      <Keys
        text={fromKeyboard && box
          ? $t('overlay.hint.kbd')
          : box
            ? $t('overlay.hint.after')
            : $t('overlay.hint.start')}
      />
    </div>
  {/if}
{/if}

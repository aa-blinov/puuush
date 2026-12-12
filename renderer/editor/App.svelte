<script>
  /**
   * The screenshot editor: a canvas with annotations between the region
   * pick and the send.
   *
   * The shapes live in a list in the coordinates of the screenshot, the
   * canvas is repainted whole after every change. For a screenshot that
   * is cheaper and safer than holding layers: one shot, dozens of shapes.
   */
  import { onMount, tick } from 'svelte';
  import { setLang, t } from '../shared/i18n.js';
  import { applyThemeMode } from '../shared/theme-mode.js';
  import {
    TOOLS, COLORS, WIDTHS, unit, render, pick, moved, constrain, normalizeCrop,
    nextStep, exportPng, fontSize,
  } from './engine.js';

  const ICONS = {
    select: 'M5 3l14 8-6 2-3 6z',
    pen: 'M4 20l4-1 11-11-3-3L5 16zM14 6l3 3',
    marker: 'M4 20h6M9 15l8-8 3 3-8 8H9z',
    line: 'M5 19L19 5',
    arrow: 'M5 19L19 5M10 5h9v9',
    rect: 'M4 6h16v12H4z',
    ellipse: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7z',
    text: 'M5 6V4h14v2M12 4v16M9 20h6',
    step: 'M12 4a8 8 0 100 16 8 8 0 000-16zM11 9l1.5-1v8',
    blur: 'M4 4h5v5H4zM15 4h5v5h-5zM9.5 9.5h5v5h-5zM4 15h5v5H4zM15 15h5v5h-5z',
    crop: 'M7 3v14h14M3 7h14v14',
  };
  const KEYS = { v: 'select', p: 'pen', h: 'marker', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', t: 'text', n: 'step', b: 'blur', c: 'crop' };

  let img = null;
  let W = 0;
  let H = 0;
  let u = 1;
  let canvas;
  let stage;
  let photoMode = 'link';

  let state = { shapes: [], crop: null };
  let undoStack = [];
  let redoStack = [];

  let tool = 'arrow';
  let color = COLORS[0];
  let widthIdx = 1;
  let selected = -1;

  let draft = null; // a shape in the making
  let cropDraft = null;
  let drag = null; // the move of the selected shape
  let editing = null; // { x, y, text, index }

  let zoom = 0; // 0 — fit to the window
  let stageW = 0;
  let stageH = 0;

  $: fit = img ? Math.min(1, Math.max(0.05, (stageW - 48) / W), Math.max(0.05, (stageH - 48) / H)) : 1;
  $: scale = zoom || fit;
  $: dispW = Math.round(W * scale);
  $: dispH = Math.round(H * scale);

  // Any change of the state, the selection or the draft repaints the canvas.
  $: if (canvas && img) draw(state, draft, cropDraft, selected, tool);

  function draw() {
    if (!canvas || !img) return;
    const ctx = canvas.getContext('2d');
    const shapes = draft ? [...state.shapes, draft] : state.shapes;
    render(
      ctx,
      img,
      { shapes, crop: state.crop },
      u,
      {
        selected: tool === 'select' && selected >= 0 ? state.shapes[selected] : null,
        crop: cropDraft,
        showCrop: tool === 'crop' || !!cropDraft,
      },
    );
  }

  function commit(next) {
    undoStack = [...undoStack, state];
    if (undoStack.length > 100) undoStack = undoStack.slice(-100);
    redoStack = [];
    state = next;
  }

  function undo() {
    if (editing) return;
    if (!undoStack.length) return;
    redoStack = [...redoStack, state];
    state = undoStack[undoStack.length - 1];
    undoStack = undoStack.slice(0, -1);
    selected = -1;
  }

  function redo() {
    if (editing || !redoStack.length) return;
    undoStack = [...undoStack, state];
    state = redoStack[redoStack.length - 1];
    redoStack = redoStack.slice(0, -1);
    selected = -1;
  }

  function removeSelected() {
    if (selected < 0) return;
    commit({ ...state, shapes: state.shapes.filter((_, i) => i !== selected) });
    selected = -1;
  }

  function resetCrop() {
    if (state.crop) commit({ ...state, crop: null });
  }

  function toImage(e) {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height];
  }

  function base(type, x, y) {
    return { type, color, w: WIDTHS[widthIdx], x1: x, y1: y, x2: x, y2: y };
  }

  function onDown(e) {
    if (!img || e.button !== 0) return;
    if (editing) {
      commitText();
      return;
    }
    const [x, y] = toImage(e);
    canvas.setPointerCapture(e.pointerId);
    if (tool === 'select') {
      selected = pick(state.shapes, x, y, u);
      if (selected >= 0) drag = { x, y, orig: state.shapes[selected], moved: false };
      return;
    }
    if (tool === 'text') {
      editing = { x, y, text: '', index: null };
      return;
    }
    if (tool === 'step') {
      commit({
        ...state,
        shapes: [...state.shapes, { ...base('step', x, y), n: nextStep(state.shapes) }],
      });
      return;
    }
    if (tool === 'crop') {
      cropDraft = { x, y, w: 0, h: 0, ox: x, oy: y };
      return;
    }
    if (tool === 'pen' || tool === 'marker') {
      draft = { ...base(tool, x, y), points: [[x, y]] };
      return;
    }
    draft = base(tool, x, y);
  }

  function onMove(e) {
    if (!img) return;
    const [x, y] = toImage(e);
    if (drag) {
      const s = moved(drag.orig, x - drag.x, y - drag.y);
      state = { ...state, shapes: state.shapes.map((o, i) => (i === selected ? s : o)) };
      drag.moved = true;
      return;
    }
    if (cropDraft) {
      const c = normalizeCrop(cropDraft.ox, cropDraft.oy, x, y, W, H);
      cropDraft = { ...(c || { x: cropDraft.ox, y: cropDraft.oy, w: 0, h: 0 }), ox: cropDraft.ox, oy: cropDraft.oy };
      return;
    }
    if (!draft) return;
    if (draft.points) {
      draft = { ...draft, points: [...draft.points, [x, y]] };
      return;
    }
    let [x2, y2] = [x, y];
    if (e.shiftKey && draft.type !== 'blur') [x2, y2] = constrain(draft.type, draft.x1, draft.y1, x, y);
    draft = { ...draft, x2, y2 };
  }

  function onUp(e) {
    if (drag) {
      if (drag.moved) {
        // The move went straight into state: the history gets the state before the move.
        const after = state;
        const orig = drag.orig;
        undoStack = [
          ...undoStack,
          { ...after, shapes: after.shapes.map((o, i) => (i === selected ? orig : o)) },
        ];
        redoStack = [];
      }
      drag = null;
      return;
    }
    if (cropDraft) {
      const c = cropDraft.w >= 8 && cropDraft.h >= 8 ? { x: cropDraft.x, y: cropDraft.y, w: cropDraft.w, h: cropDraft.h } : null;
      cropDraft = null;
      if (c) commit({ ...state, crop: c });
      return;
    }
    if (!draft) return;
    const s = draft;
    draft = null;
    // A stray click without a drag leaves no invisible shape.
    const tiny = s.points ? s.points.length < 2 : Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < 4 * u;
    if (!tiny) commit({ ...state, shapes: [...state.shapes, s] });
  }

  function onDblClick(e) {
    if (tool !== 'select') return;
    const [x, y] = toImage(e);
    const i = pick(state.shapes, x, y, u);
    if (i >= 0 && state.shapes[i].type === 'text') {
      const s = state.shapes[i];
      color = s.color;
      editing = { x: s.x1, y: s.y1, text: s.text, index: i };
    }
  }

  async function commitText() {
    if (!editing) return;
    const e = editing;
    editing = null;
    const text = e.text.replace(/\s+$/, '');
    if (e.index !== null) {
      const old = state.shapes[e.index];
      if (!text) commit({ ...state, shapes: state.shapes.filter((_, i) => i !== e.index) });
      else if (text !== old.text || color !== old.color) {
        commit({ ...state, shapes: state.shapes.map((o, i) => (i === e.index ? { ...o, text, color } : o)) });
      }
      return;
    }
    if (!text) return;
    commit({ ...state, shapes: [...state.shapes, { ...base('text', e.x, e.y), text }] });
    await tick();
  }

  function focusOnMount(node) {
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }

  function onTextKey(e) {
    e.stopPropagation();
    if (e.key === 'Escape') {
      editing = null;
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      commitText();
    }
  }

  function pickColor(c) {
    color = c;
    // The colour of the selected annotation changes together with the palette: easier to undo.
    if (tool === 'select' && selected >= 0) {
      commit({ ...state, shapes: state.shapes.map((o, i) => (i === selected ? { ...o, color: c } : o)) });
    }
  }

  function pickSize(i) {
    widthIdx = i;
    if (tool === 'select' && selected >= 0) {
      commit({ ...state, shapes: state.shapes.map((o, i2) => (i2 === selected ? { ...o, w: WIDTHS[i] } : o)) });
    }
  }

  function setTool(next) {
    if (editing) commitText();
    tool = next;
    if (next !== 'select') selected = -1;
  }

  function done(action) {
    if (!img) return;
    if (editing) commitText();
    if (action === 'cancel') return window.puuushEditor.finish('cancel');
    window.puuushEditor.finish(action, exportPng(img, state, u));
  }

  function onKey(e) {
    if (editing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z') {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    } else if (mod && k === 'y') {
      e.preventDefault();
      redo();
    } else if (mod && k === 'c') {
      e.preventDefault();
      done('copy');
    } else if (mod && k === 's') {
      e.preventDefault();
      done('send');
    } else if (k === 'enter') {
      e.preventDefault();
      done('send');
    } else if (k === 'escape') {
      done('cancel');
    } else if (k === 'delete' || k === 'backspace') {
      removeSelected();
    } else if (!mod && !e.altKey && KEYS[k]) {
      setTool(KEYS[k]);
    } else if (mod && (k === '=' || k === '+')) {
      e.preventDefault();
      zoomBy(1.25);
    } else if (mod && k === '-') {
      e.preventDefault();
      zoomBy(0.8);
    } else if (mod && k === '0') {
      e.preventDefault();
      zoom = 0;
    }
  }

  function zoomBy(f) {
    zoom = Math.min(4, Math.max(0.1, (zoom || fit) * f));
  }

  function onWheel(e) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.1 : 0.9);
  }

  onMount(() => {
    window.puuushEditor.onInit(({ dataUrl, lang, theme, photoMode: mode }) => {
      if (lang) {
        setLang(lang);
        document.documentElement.lang = lang;
      }
      applyThemeMode(theme);
      if (mode) photoMode = mode;
      const el = new Image();
      el.onload = () => {
        W = el.naturalWidth;
        H = el.naturalHeight;
        u = unit(W, H);
        img = el;
      };
      el.src = dataUrl;
    });
  });

  $: hint =
    tool === 'text' ? $t('editor.hint.text')
    : tool === 'crop' ? $t('editor.hint.crop')
    : tool === 'blur' ? $t('editor.hint.blur')
    : tool === 'select' ? $t('editor.hint.select')
    : '';
</script>

<svelte:window on:keydown={onKey} />

<div class="editor">
  <header class="top">
    <div class="tools" role="toolbar">
      {#each TOOLS as name}
        <button
          class="tool"
          class:on={tool === name}
          title={$t('editor.tool.' + name)}
          aria-label={$t('editor.tool.' + name)}
          aria-pressed={tool === name}
          on:click={() => setTool(name)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>
        </button>
      {/each}
    </div>
    <div class="hint">{hint}</div>
  </header>

  <main class="stage" bind:this={stage} bind:clientWidth={stageW} bind:clientHeight={stageH} on:wheel={onWheel}>
    {#if img}
      <div class="sheet" style="width:{dispW}px;height:{dispH}px">
        <canvas
          bind:this={canvas}
          width={W}
          height={H}
          class:cross={tool !== 'select'}
          on:pointerdown={onDown}
          on:pointermove={onMove}
          on:pointerup={onUp}
          on:pointercancel={onUp}
          on:dblclick={onDblClick}
        ></canvas>
        {#if editing}
          <textarea
            class="typing"
            use:focusOnMount
            bind:value={editing.text}
            on:keydown={onTextKey}
            on:blur={commitText}
            placeholder={$t('editor.textPlaceholder')}
            rows="1"
            style="left:{editing.x * scale}px;top:{editing.y * scale}px;color:{color};font-size:{fontSize({ w: WIDTHS[widthIdx] }, u) * scale}px"
          ></textarea>
        {/if}
      </div>
    {:else}
      <div class="loading">{$t('editor.loading')}</div>
    {/if}
  </main>

  <footer class="bottom">
    <div class="group" role="group" aria-label={$t('editor.color')}>
      {#each COLORS as c}
        <button
          class="swatch"
          class:on={color === c}
          style="--c:{c}"
          title={c}
          aria-label={c}
          on:click={() => pickColor(c)}
        ></button>
      {/each}
    </div>
    <div class="group" role="group" aria-label={$t('editor.size')}>
      {#each WIDTHS as _, i}
        <button
          class="size"
          class:on={widthIdx === i}
          title={$t(['editor.size.s', 'editor.size.m', 'editor.size.l'][i])}
          aria-label={$t(['editor.size.s', 'editor.size.m', 'editor.size.l'][i])}
          on:click={() => pickSize(i)}
        >
          <span style="height:{2 + i * 2.5}px"></span>
        </button>
      {/each}
    </div>
    <div class="group">
      <button class="plain" title={$t('editor.undo')} aria-label={$t('editor.undo')} disabled={!undoStack.length} on:click={undo}>↶</button>
      <button class="plain" title={$t('editor.redo')} aria-label={$t('editor.redo')} disabled={!redoStack.length} on:click={redo}>↷</button>
      <button class="plain" title={$t('editor.delete')} aria-label={$t('editor.delete')} disabled={selected < 0} on:click={removeSelected}>✕</button>
      {#if state.crop}
        <button class="text-btn" on:click={resetCrop}>{$t('editor.resetCrop')}</button>
      {/if}
    </div>
    <div class="spacer"></div>
    <div class="group">
      <button class="plain" title={$t('editor.zoomOut')} aria-label={$t('editor.zoomOut')} on:click={() => zoomBy(0.8)}>−</button>
      <button class="text-btn zoom" title={$t('editor.fit')} on:click={() => (zoom = 0)}>{Math.round(scale * 100)}%</button>
      <button class="plain" title={$t('editor.zoomIn')} aria-label={$t('editor.zoomIn')} on:click={() => zoomBy(1.25)}>+</button>
    </div>
    <button class="text-btn" on:click={() => done('cancel')}>{$t('editor.cancel')}</button>
    {#if photoMode !== 'clipboard'}
      <button class="text-btn" on:click={() => done('copy')}>{$t('editor.copyImage')}</button>
    {/if}
    <button class="primary" on:click={() => done('send')}>
      {photoMode === 'clipboard' ? $t('editor.copyImage') : $t('editor.upload')}
    </button>
  </footer>
</div>

<style>
  .editor {
    display: grid;
    grid-template-rows: 40px 1fr auto;
    height: 100vh;
    background: var(--ui-bg);
    color: var(--ui-ink);
    font-size: 12px;
    user-select: none;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 0 150px 0 10px;
    -webkit-app-region: drag;
    border-bottom: 1px solid var(--ui-line);
  }
  .tools,
  .group {
    display: flex;
    align-items: center;
    gap: 3px;
    -webkit-app-region: no-drag;
  }
  .hint {
    color: var(--ui-ink-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    border: 1px solid transparent;
    background: none;
    border-radius: 6px;
  }
  button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 1px;
  }
  .tool {
    width: 30px;
    height: 28px;
    display: grid;
    place-items: center;
  }
  .tool svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .tool:hover,
  .plain:hover:not(:disabled),
  .text-btn:hover {
    background: var(--ui-surface);
  }
  .tool.on {
    background: var(--ui-ink);
    color: var(--ui-bg);
  }
  .stage {
    position: relative;
    overflow: auto;
    display: grid;
    padding: 24px;
    background:
      repeating-conic-gradient(var(--ui-surface) 0% 25%, transparent 0% 50%) 0 0 / 16px 16px;
  }
  .sheet {
    position: relative;
    margin: auto;
    box-shadow: 0 6px 28px rgba(0, 0, 0, 0.35);
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }
  canvas.cross {
    cursor: crosshair;
  }
  .typing {
    position: absolute;
    min-width: 120px;
    margin: 0;
    padding: 0;
    border: 1px dashed var(--ui-accent);
    background: rgba(0, 0, 0, 0.18);
    font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
    font-weight: 600;
    line-height: 1.25;
    resize: none;
    overflow: hidden;
    field-sizing: content;
    outline: none;
    user-select: text;
  }
  .loading {
    margin: auto;
    color: var(--ui-ink-muted);
  }
  .bottom {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 8px 12px;
    border-top: 1px solid var(--ui-line);
    flex-wrap: wrap;
  }
  .spacer {
    flex: 1;
  }
  .swatch {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--c);
    border: 2px solid var(--ui-line);
  }
  .swatch.on {
    border-color: var(--ui-ink);
    box-shadow: 0 0 0 2px var(--ui-bg) inset;
  }
  .size {
    width: 30px;
    height: 26px;
    display: grid;
    place-items: center;
  }
  .size span {
    display: block;
    width: 18px;
    background: currentColor;
    border-radius: 3px;
  }
  .size.on {
    background: var(--ui-surface);
    border-color: var(--ui-line);
  }
  .plain {
    width: 28px;
    height: 26px;
    font-size: 15px;
  }
  .text-btn {
    padding: 5px 10px;
    border-color: var(--ui-line);
  }
  .zoom {
    min-width: 54px;
    padding: 5px 4px;
    border-color: transparent;
  }
  .primary {
    padding: 6px 16px;
    background: var(--ui-ink);
    color: var(--ui-bg);
    font-weight: 600;
  }
  .primary:hover {
    filter: brightness(1.08);
  }
</style>

<script>
  /**
   * Панель записи: время, пауза и остановка.
   *
   * Живёт поверх всех окон, но фокус не забирает: showInactive в главном
   * процессе. Кнопки шлют команду и ничего не решают сами, состояние всегда
   * приходит обратно из главного процесса — так панель и трей не расходятся.
   * Кнопки — IconButton кита; свой CSS задаёт только рамку панели (окно
   * прозрачное) и стоп-кнопку под danger кита.
   */
  import { IconButton } from '@monos/ui';

  let ru = false;
  let paused = false;
  let elapsed = 0;

  function clock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  }

  if (window.puuushChrome) {
    window.puuushChrome.onState((payload) => {
      if (!payload) return;
      if (payload.lang) document.documentElement.lang = payload.lang;
      ru = payload.lang === 'ru';
      paused = payload.state === 'paused';
      elapsed = payload.elapsed || 0;
    });
  }

  // Класс на body — прежний контракт панели: по нему работает индикация паузы.
  $: document.body.classList.toggle('paused', paused);

  function toggle() {
    window.puuushChrome.action(paused ? 'resume' : 'pause');
  }

  function stop() {
    window.puuushChrome.action('stop');
  }
</script>

<div class="panel" class:paused>
  <span class="dot" aria-hidden="true"></span>
  <span class="time" id="time">{clock(elapsed)}</span>
  <span class="spacer"></span>
  <IconButton
    id="toggle"
    size="md"
    variant="outline"
    label={paused ? (ru ? 'Продолжить' : 'Resume') : ru ? 'Пауза' : 'Pause'}
    on:click={toggle}
  >
    {#if paused}
      <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
        <path d="M5 3.5v9l7-4.5z" />
      </svg>
    {:else}
      <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
        <rect x="4" y="3" width="3" height="10" rx="1" />
        <rect x="9" y="3" width="3" height="10" rx="1" />
      </svg>
    {/if}
  </IconButton>
  <IconButton
    id="stop"
    size="md"
    variant="ghost"
    label={ru ? 'Остановить' : 'Stop'}
    class="stop-btn"
    on:click={stop}
  >
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
      <rect x="4" y="4" width="8" height="8" rx="1.5" />
    </svg>
  </IconButton>
</div>

<style>
  .panel {
    display: flex;
    align-items: center;
    gap: var(--ui-space-snug);
    height: 100%;
    box-sizing: border-box;
    padding: 0 var(--ui-space-input) 0 var(--ui-space-base);
    border-radius: var(--ui-radius);
    background: color-mix(in srgb, var(--ui-surface) 92%, transparent);
    border: 1px solid var(--ui-line);
    color: var(--ui-ink);
    font: 500 13px/1 var(--ui-font);
    -webkit-app-region: drag;
  }

  .panel :global(button) {
    -webkit-app-region: no-drag;
  }

  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex: none;
    background: var(--ui-danger);
    animation: blink 1.1s ease-in-out infinite;
  }

  .time {
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.02em;
    min-width: 44px;
  }

  .spacer {
    flex: 1;
  }

  .panel.paused .dot {
    background: var(--ui-warning);
    animation: none;
    opacity: 1;
  }

  /* Стоп — опасное действие: заливка и текст, как у danger-кнопки кита. */
  :global(.stop-btn) {
    background: var(--ui-danger-text);
    color: var(--ui-bg);
  }

  :global(.stop-btn:hover) {
    background: color-mix(in srgb, var(--ui-danger-text) 88%, var(--ui-ink));
    color: var(--ui-bg);
  }

  @keyframes blink {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.15;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dot {
      animation: none;
    }
  }
</style>

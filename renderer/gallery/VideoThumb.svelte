<script>
  /**
   * Миниатюра видео в сетке галереи: плеер кита монтируется только когда
   * карточка рядом с видимой областью. Полный VideoPlayer на каждую карточку
   * сразу — десятки поддеревьев контролов ради кадров, которых ещё не видно.
   */
  import { onDestroy, onMount } from 'svelte';
  import { VideoPlayer } from '@monos/ui';

  export let src = '';
  export let label = '';
  export let playerProps = {};

  let hostEl = null;
  let mounted = false;
  let observer = null;

  onMount(() => {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          mounted = true;
          observer.disconnect();
        }
      },
      { rootMargin: '240px' },
    );
    if (hostEl) observer.observe(hostEl);
  });
  onDestroy(() => observer && observer.disconnect());
</script>

<div class="h-full w-full" data-testid="video-thumb" bind:this={hostEl} on:pointerenter={() => (mounted = true)}>
  {#if mounted}
    <VideoPlayer {src} {label} {...playerProps} class="video-fill h-full w-full" />
  {:else}
    <div class="flex h-full w-full items-center justify-center bg-canvas" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="24" height="24" fill="currentColor" class="text-ink-faint">
        <path d="M5 3.5v9l7-4.5z" />
      </svg>
    </div>
  {/if}
</div>

<script>
  /**
   * A section of the settings window: a kit card with a heading and content.
   *
   * The surface, the border and the resting shadow are the kit's Card; the
   * app adds only the section heading (plain case, aligned left: small caps
   * with letter spacing read badly) and the rhythm: the gap between
   * sections from the kit scale (section), between the heading and the first
   * field (comfortable).
   */
  import { Card } from '@monos/ui';

  export let title = '';
  /** The first section of the page: the header already has its gap, one card. */
  export let first = false;
</script>

<section class={first ? '' : 'mt-section'}>
  <Card padding="lg">
    <div class="flex items-start justify-between gap-3">
      <h2 class="text-left text-base font-semibold text-ink">{title}</h2>
      {#if $$slots.actions}
        <div class="flex shrink-0 items-center gap-3">
          <slot name="actions" />
        </div>
      {/if}
    </div>
    <div class="mt-comfortable space-y-comfortable">
      <slot />
    </div>
  </Card>
</section>

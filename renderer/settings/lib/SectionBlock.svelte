<script>
  /**
   * Раздел окна настроек: карточка кита с заголовком и содержимым.
   *
   * Поверхность, граница и тень покоя — Card кита; приложение добавляет
   * только заголовок раздела (обычным регистром, по левому краю: капслок с
   разрядкой по-русски читается плохо) и ритм: отступ между разделами из шкалы кита
   * (section), между заголовком и первым полем (comfortable).
   */
  import { Card } from '@monos/ui';

  export let title = '';
  /** Первый раздел страницы: над ним и так отступ шапки, карточка одна. */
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

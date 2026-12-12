<script>
  /**
   * Text with keys.
   *
   * The hint of the region picker lists keys, and keys have to look like
   * keys: in a separate case, not as letters in a sentence. So the sentence
   * lives in the dictionary whole, and a real key stands in at {confirm},
   * {cancel} and {space}.
   */
  import { Kbd } from '@monos/ui';

  export let text = '';

  const KEYS = { confirm: 'Enter', cancel: 'Esc', space: 'Space', arrows: '←↑↓→' };

  $: parts = text.split(/(\{confirm\}|\{cancel\}|\{space\}|\{arrows\})/).filter(Boolean);
</script>

{#each parts as part}
  {#if KEYS[part.replace(/[{}]/g, '')]}
    <Kbd>{KEYS[part.replace(/[{}]/g, '')]}</Kbd>
  {:else}{part}{/if}
{/each}

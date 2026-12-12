<script>
  import { onMount } from 'svelte';
  import {
    Button,
    Card,
    Container,
    EmptyState,
    List,
    Menu,
    Modal,
    Notice,
    PageHeader,
    SearchField,
    SegmentedControl,
    Skeleton,
    VideoPlayer,
  } from '@monos/ui';
  import { lang, t } from '../shared/i18n.js';
  import { segmentedArrows } from '../shared/segmented.js';
  import VideoThumb from './VideoThumb.svelte';

  const bridge = window.puuush;

  let items = [];
  let totalCount = 0;
  let loading = true;
  let error = '';
  let status = '';
  let statusKind = 'info';
  let filter = 'all';
  let query = '';
  let preview = null;
  let previewOpen = false;
  let gridEl = null;
  /** Roving tabindex: only one card stands in the tab flow. */
  let focusIndex = 0;
  let statusTimer = null;

  // The document language follows the language of the rows: otherwise a
  // screen reader pronounces English words by Russian rules, while the html
  // carries a baked-in value.
  $: document.documentElement.lang = $lang;
  $: document.title = `puuush — ${$t('ui.gallery.title')}`;

  // A ghost takes no card: a file that vanished from disk is shown as a row
  // under the grid, and the live grid does not stand a third of empty boxes.
  $: present = items.filter((item) => !item.file || item.exists);
  $: missing = items.filter((item) => item.file && !item.exists);
  $: queryLower = query.trim().toLowerCase();
  $: matchesFilter = (item) => filter === 'all' || item.kind === filter;
  $: matchesQuery = (item) =>
    !queryLower ||
    (item.name + ' ' + hostLabel(item.host || '') + ' ' + kindLabel(item.kind) + ' ' + dateLabel(item.at))
      .toLowerCase()
      .includes(queryLower);
  $: visibleItems = present.filter((item) => matchesFilter(item) && matchesQuery(item));
  $: visibleMissing = missing.filter((item) => matchesFilter(item) && matchesQuery(item));
  // The filter has shrunk — the one tab stop must not stay outside the list.
  $: if (focusIndex >= visibleItems.length) focusIndex = 0;
  $: filterOptions = buildFilterOptions($t);

  // The kit player's words come from the dictionary, like everything else;
  // one object for the preview dialog and for the grid thumbnails, so the
  // labels are not duplicated.
  $: videoLabels = {
    playLabel: $t('ui.video.play'),
    pauseLabel: $t('ui.video.pause'),
    muteLabel: $t('ui.video.mute'),
    unmuteLabel: $t('ui.video.unmute'),
    volumeLabel: $t('ui.video.volume'),
    seekLabel: $t('ui.video.seek'),
    speedLabel: $t('ui.video.speed'),
    fullscreenLabel: $t('ui.video.fullscreen'),
    exitFullscreenLabel: $t('ui.video.exitFullscreen'),
    pipLabel: $t('ui.video.pip'),
    loadingLabel: $t('ui.video.loading'),
    errorLabel: $t('ui.video.error'),
    timeText: (current, total) => $t('ui.video.time', { current, total }),
  };

  // Rows of missing files for the kit's List; the metadata is the second row.
  $: missingListItems = visibleMissing.map((item) => ({
    id: item.id,
    label: item.name,
    description:
      [
        item.at ? dateLabel(item.at) : '',
        item.host ? hostLabel(item.host) : '',
        item.expiresAt
          ? item.expiresAt < Date.now()
            ? $t('ui.gallery.expired')
            : $t('ui.history.until', { date: dateOnlyLabel(item.expiresAt) })
          : '',
      ]
        .filter(Boolean)
        .join(' · ') || undefined,
  }));
  $: missingById = Object.fromEntries(visibleMissing.map((item) => [item.id, item]));

  onMount(() => {
    load();
    bridge.onProgress((progress) => {
      if (progress && ['done', 'copied'].includes(progress.state)) load();
    });
  });

  async function load() {
    loading = true;
    error = '';
    try {
      const r = await bridge.getGallery();
      items = Array.isArray(r) ? r : r.items || [];
      totalCount = Array.isArray(r) ? items.length : r.total || items.length;
    } catch (e) {
      error = e && e.message ? e.message : $t('ui.gallery.loadFailed');
    } finally {
      loading = false;
    }
  }

  function buildFilterOptions(tr) {
    return ['all', 'image', 'gif', 'video', 'file'].map((value) => ({
      value,
      label: tr(`ui.gallery.filter.${value}`),
    }));
  }

  function kindLabel(kind) {
    return $t(`ui.gallery.kind.${kind}`);
  }

  function dateLabel(at) {
    if (!at) return '';
    return new Date(at).toLocaleString($lang === 'ru' ? 'ru-RU' : 'en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }

  function dateOnlyLabel(at) {
    if (!at) return '';
    return new Date(at).toLocaleDateString($lang === 'ru' ? 'ru-RU' : 'en-GB');
  }

  /** The host in the metadata — a word from the dictionary, not an inner key. */
  function hostLabel(host) {
    if (!host) return '';
    if (host === 'disk') return $t('ui.gallery.hostDisk');
    const key = `host.${host}`;
    const label = $t(key);
    return label === key ? host : label;
  }

  /**
   * The result line clears itself: "Link copied" must not hang over the
   * grid until the next action, like a poster that lost its meaning.
   */
  function setStatusLine(text, kind = 'info') {
    status = text;
    statusKind = kind;
    if (statusTimer) clearTimeout(statusTimer);
    // Errors do not clear themselves: a success confirmation may go, a refusal may not.
    if (text && (kind === 'info' || kind === 'success')) statusTimer = setTimeout(() => (status = ''), 6000);
  }

  /** The main action of the card: the link matters most, the file is a fallback. */
  function primaryOf(item) {
    if (item.url) return { action: 'copy-link', label: $t('ui.gallery.copyLink') };
    if (item.exists) {
      return {
        action: 'copy-file',
        label: $t(item.kind === 'image' ? 'ui.gallery.copyImage' : 'ui.gallery.copyFile'),
      };
    }
    return null;
  }

  /** The items of the "More" menu: the file actions in one list, the way the kit expects them. */
  function tailItemsOf(item) {
    const items = [];
    if (item.url) {
      items.push({ value: 'open-link', label: $t('ui.gallery.openLink') });
      items.push({
        value: 'copy-file',
        label: $t(item.kind === 'image' ? 'ui.gallery.copyImage' : 'ui.gallery.copyFile'),
      });
    }
    items.push(
      { value: 'open-file', label: $t('ui.gallery.openFile') },
      { value: 'show-file', label: $t('ui.gallery.showFile') },
      { value: 'save-copy', label: $t('ui.gallery.saveCopy') },
      { value: 'move-file', label: $t('ui.gallery.moveFile') },
    );
    return items;
  }

  async function act(item, action) {
    setStatusLine('');
    try {
      const result = await bridge.galleryAction(item.id, action);
      if (result && result.cancelled) return;
      if (!result || !result.ok) {
        if (result && result.reason === 'same-folder') {
          setStatusLine($t('ui.gallery.sameFolder'), 'warning');
          return;
        }
        setStatusLine($t(result && result.reason === 'clipboard'
          ? 'ui.gallery.copyFailed'
          : 'ui.gallery.unavailable'), 'danger');
        return;
      }
      setStatusLine(
        result.sourceRemains
          ? $t('ui.gallery.sourceRemains')
          : action === 'copy-link'
            ? $t('ui.gallery.linkCopied', { name: item.name })
            : $t('ui.gallery.actionDone'),
        'success',
      );
      if (action === 'move-file') await load();
    } catch (e) {
      setStatusLine(e && e.message ? e.message : $t('ui.gallery.actionFailed'), 'danger');
    }
  }

  /** Enter or Space on a card: the preview, and without one the main action. */
  function activate(item) {
    if (previewable(item)) {
      openPreview(item);
    } else {
      const primary = primaryOf(item);
      if (primary) act(item, primary.action);
    }
  }

  function previewable(item) {
    return !!(item.thumbnail || item.mediaUrl);
  }

  /**
   * The keyboard of the card, but not of the menu inside it: the arrows and
   * Enter belong to the Menu, and passing them on to the grid would open
   * the preview over the selected item.
   */
  function onArticleKeydown(event, index, total) {
    const t = event.target;
    if (t instanceof Element && (t.closest('[role="menu"]') || t.closest('[role="region"]'))) return;
    // Enter/Space on the buttons inside a card is their own action, not the
    // preview: the card handler caught the press here, and "Copy link"
    // from the keyboard did not fire at all.
    if ((event.key === 'Enter' || event.key === ' ') && t !== event.currentTarget) return;
    onCardKeydown(event, index, total);
  }

  // The preview is the kit's Modal: it keeps the focus inside, Esc and the
  // return of the focus to the card itself; the app only names the opened
  // file and closes it on the button.
  function openPreview(item) {
    preview = item;
    previewOpen = true;
  }

  function closePreview() {
    preview = null;
    previewOpen = false;
  }

  /** The arrows walk the grid; the columns are counted by the actual layout. */
  function onCardKeydown(event, index, total) {
    const cards = gridEl ? gridEl.querySelectorAll('article') : [];
    if (!cards.length) return;
    const first = cards[0];
    const cols = Array.prototype.filter.call(cards, (c) => c.offsetTop === first.offsetTop).length;
    const move = (delta) => {
      const next = Math.min(total - 1, Math.max(0, index + delta));
      event.preventDefault();
      focusIndex = next;
      cards[next].focus();
    };
    if (event.key === 'ArrowRight') return move(1);
    if (event.key === 'ArrowLeft') return move(-1);
    if (event.key === 'ArrowDown') return move(cols);
    if (event.key === 'ArrowUp') return move(-cols);
    if (event.key === 'Home') return move(-index);
    if (event.key === 'End') return move(total - 1 - index);
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate(visibleItems[index]);
    }
  }

</script>

<div class="flex h-screen min-h-0 flex-col overflow-hidden bg-bg">
  <div class="window-drag" aria-hidden="true"></div>
  <div class="min-h-0 flex-1 overflow-y-auto">
  <Container size="xl" class="page page-pad">
  <PageHeader
    class="[&>div:last-child]:ms-auto [&>div:last-child]:justify-end"
    title={$t('ui.gallery.title')}
    description={$t('ui.gallery.description')}
  >
    <svelte:fragment slot="actions">
      <Button variant="secondary" loading={loading} on:click={load}>
        {$t('ui.gallery.refresh')}
      </Button>
    </svelte:fragment>
  </PageHeader>

  <main class="mt-roomy space-y-comfortable">
    <div class="flex flex-wrap items-center gap-3">
      <div class="w-full min-w-[180px] flex-1 sm:max-w-[280px]">
        <SearchField
          bind:value={query}
          placeholder={$t('ui.gallery.searchPlaceholder')}
          label={$t('ui.gallery.search')}
          size="sm"
        />
      </div>
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <div on:keydown={segmentedArrows}>
        <SegmentedControl
          options={filterOptions}
          bind:value={filter}
          label={$t('ui.gallery.filter')}
          size="sm"
        />
      </div>
    </div>

    {#if totalCount > items.length}
      <p class="text-xs text-ink-faint">{$t('ui.gallery.showingRecent', { shown: items.length, total: totalCount })}</p>
    {/if}

    {#if status}
      <Notice tone={statusKind}>{status}</Notice>
    {/if}

    {#if error}
      <EmptyState title={$t('ui.gallery.loadFailed')} description={error} />
    {:else if loading && !items.length}
      <p class="text-sm text-ink-soft" role="status">{$t('ui.gallery.loading')}</p>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-hidden="true">
        {#each [0, 1, 2] as n (n)}
          <Skeleton height="16rem" />
        {/each}
      </div>
    {:else if !visibleItems.length && !visibleMissing.length}
      {#if queryLower}
        <EmptyState
          title={$t('ui.gallery.noQueryTitle', { query: query.trim() })}
          description={$t('ui.gallery.noQueryDescription')}
        >
          <svelte:fragment slot="actions">
            <Button variant="secondary" size="sm" on:click={() => (query = '')}>{$t('ui.gallery.clearSearch')}</Button>
            <Button
              variant="quiet"
              size="sm"
              on:click={() => {
                query = '';
                filter = 'all';
              }}>{$t('ui.gallery.filter.all')}</Button>
          </svelte:fragment>
        </EmptyState>
      {:else}
        <EmptyState
          title={$t(items.length ? 'ui.gallery.noMatches' : 'ui.gallery.emptyTitle')}
          description={$t(items.length ? 'ui.gallery.noMatchesDescription' : 'ui.gallery.emptyDescription')}
        >
          <svelte:fragment slot="actions">
            {#if !items.length}
              <Button variant="primary" size="sm" on:click={() => bridge.shoot('link')}>
                {$t('ui.gallery.takeShot')}
              </Button>
            {/if}
          </svelte:fragment>
        </EmptyState>
      {/if}
    {:else}
      {#if visibleItems.length}
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" bind:this={gridEl}>
          {#each visibleItems as item, index (item.id)}
            <!-- The kit's Card gives the surfaces; the article inside carries the
                 semantics and the grid keyboard that Card does not pass on. -->
            <Card padding="none" class="transition-shadow duration-fast hover:shadow-lift">
            <article
              tabindex={index === focusIndex ? 0 : -1}
              on:focus={() => (focusIndex = index)}
              on:keydown={(event) => onArticleKeydown(event, index, visibleItems.length)}
              class="focus-visible:outline-2 focus-visible:outline-ink focus-visible:outline-offset-[-2px]"
              style:animation-delay="{Math.min(index, 8) * 35}ms"
            >
              {#if previewable(item)}
                <div class="flex aspect-video w-full items-center justify-center overflow-hidden rounded-t-ui bg-canvas text-ink-soft">
                  {#if item.kind === 'video' && item.mediaUrl}
                    <VideoThumb
                      src={item.mediaUrl}
                      label={$t('ui.gallery.preview', { name: item.name })}
                      playerProps={videoLabels}
                    />
                  {:else if item.kind === 'gif' && item.mediaUrl}
                    <button
                      type="button"
                      class="h-full w-full"
                      aria-label={$t('ui.gallery.preview', { name: item.name })}
                      on:click={() => openPreview(item)}
                    >
                      <img class="h-full w-full object-contain" src={item.mediaUrl} alt={item.name} loading="lazy" decoding="async" />
                    </button>
                  {:else}
                    <button
                      type="button"
                      class="h-full w-full"
                      aria-label={$t('ui.gallery.preview', { name: item.name })}
                      on:click={() => openPreview(item)}
                    >
                      <img
                        class="h-full w-full object-contain"
                        src={item.thumbnail ? `data:image/jpeg;base64,${item.thumbnail}` : item.mediaUrl}
                        alt={item.name}
                        loading="lazy"
                        decoding="async"
                      />
                    </button>
                  {/if}
                </div>
              {:else}
                <!-- Without a preview the card does not burn a box over one word. -->
                <div class="flex h-16 w-full items-center justify-center rounded-t-ui border-b border-line bg-canvas text-ink-soft">
                  <span class="text-xs font-medium uppercase tracking-widest">{kindLabel(item.kind)}</span>
                </div>
              {/if}

              <div class="space-y-3 p-3">
                <div class="min-w-0">
                  <p class="truncate text-sm font-medium text-ink" title={item.name}>{item.name}</p>
                  <div class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-soft">
                    <span>{kindLabel(item.kind)}</span>
                    {#if item.at}<span>{dateLabel(item.at)}</span>{/if}
                    {#if item.host}<span>{hostLabel(item.host)}</span>{/if}
                    {#if item.expiresAt}
                      <span class={item.expiresAt < Date.now() ? 'text-danger-text' : ''}>
                        {item.expiresAt < Date.now()
                          ? $t('ui.gallery.expired')
                          : $t('ui.history.until', { date: dateOnlyLabel(item.expiresAt) })}
                      </span>
                    {/if}
                  </div>
                </div>

                {#if primaryOf(item)}
                  <div class="flex flex-wrap items-center gap-3">
                    <Button
                      variant="primary"
                      size="sm"
                      aria-label={`${primaryOf(item).label} — ${item.name}`}
                      on:click={() => act(item, primaryOf(item).action)}
                    >
                      {primaryOf(item).label}
                    </Button>
                    {#if item.url && (item.kind === 'image' || item.kind === 'gif')}
                      <Button
                        variant="quiet"
                        size="sm"
                        aria-label={`${$t(item.kind === 'image' ? 'ui.gallery.copyImage' : 'ui.gallery.copyFile')} — ${item.name}`}
                        on:click={() => act(item, 'copy-file')}
                      >
                        {$t(item.kind === 'image' ? 'ui.gallery.copyImage' : 'ui.gallery.copyFile')}
                      </Button>
                    {/if}
                    {#if item.exists}
                      <Menu
                        items={tailItemsOf(item)}
                        label={$t('ui.gallery.more')}
                        on:select={(event) => act(item, event.detail.value)}
                      >
                        <svelte:fragment slot="trigger" let:toggle let:triggerProps>
                          <Button
                            variant="quiet"
                            size="sm"
                            {...triggerProps}
                            aria-label={`${$t('ui.gallery.more')} — ${item.name}`}
                            on:click={toggle}
                          >
                            {$t('ui.gallery.more')}
                          </Button>
                        </svelte:fragment>
                      </Menu>
                    {:else if item.url}
                      <!-- A link without a file: there are no file actions, only opening. -->
                      <Button variant="quiet" size="sm" on:click={() => act(item, 'open-link')}>
                        {$t('ui.gallery.openLink')}
                      </Button>
                    {/if}
                  </div>

                  {#if bridge.platform !== 'win32' && item.kind !== 'image' && item.kind !== 'gif'}
                    <p class="text-xs leading-relaxed text-ink-faint">{$t('ui.gallery.copyFileHint')}</p>
                  {/if}
                {/if}
              </div>
            </article>
            </Card>
          {/each}
        </div>
      {/if}

      {#if visibleMissing.length}
        <div class="space-y-base">
          <p class="text-xs font-medium uppercase tracking-widest text-ink-soft">
            {$t('ui.gallery.missingTitle')}
          </p>
          <List items={missingListItems}>
            <svelte:fragment slot="default" let:item>
              <span class="block truncate text-sm text-ink" title={item.label}>{item.label}</span>
            </svelte:fragment>
            <svelte:fragment slot="meta" let:item>
              {#if missingById[item.id]?.url}
                <span class="flex flex-wrap gap-x-4">
                  <Button
                    variant="quiet"
                    size="sm"
                    aria-label={`${$t('ui.gallery.copyLink')} — ${item.label}`}
                    on:click={() => act(missingById[item.id], 'copy-link')}
                  >
                    {$t('ui.gallery.copyLink')}
                  </Button>
                  <Button
                    variant="quiet"
                    size="sm"
                    aria-label={`${$t('ui.gallery.openLink')} — ${item.label}`}
                    on:click={() => act(missingById[item.id], 'open-link')}
                  >
                    {$t('ui.gallery.openLink')}
                  </Button>
                </span>
              {/if}
            </svelte:fragment>
          </List>
          <!-- The hint about copies — once above the rows, not in every one. -->
          <p class="text-xs leading-relaxed text-ink-faint">{$t('ui.gallery.fileMissing')}</p>
        </div>
      {/if}
    {/if}
  </main>
  </Container>
  </div>
</div>

<Modal
  bind:open={previewOpen}
  on:close={closePreview}
  title={preview ? preview.name : ''}
  closeLabel={$t('ui.gallery.closePreview')}
  widthClass="w-full max-w-[min(88vw,72rem)]"
>
  {#if preview}
    {#if preview.kind === 'video' && preview.mediaUrl}
      <VideoPlayer
        src={preview.mediaUrl}
        label={$t('ui.gallery.preview', { name: preview.name })}
        {...videoLabels}
      />
    {:else}
      <img
        class="max-h-[78vh] w-full rounded-ui border border-line bg-bg object-contain"
        src={preview.kind === 'gif' && preview.mediaUrl
          ? preview.mediaUrl
          : preview.thumbnail
            ? `data:image/jpeg;base64,${preview.thumbnail}`
            : preview.mediaUrl}
        alt=""
      />
    {/if}
  {/if}
  <svelte:fragment slot="footer">
    {#if preview && primaryOf(preview)}
      <Button
        variant="primary"
        size="sm"
        aria-label={`${primaryOf(preview).label} — ${preview.name}`}
        on:click={() => act(preview, primaryOf(preview).action)}
      >
        {primaryOf(preview).label}
      </Button>
    {/if}
    <Button variant="secondary" on:click={closePreview}>{$t('ui.gallery.closePreview')}</Button>
  </svelte:fragment>
</Modal>

<style>
  /* The last word of a paragraph does not hang alone on a fourth line: the
     detector flagged that break in every hint. It is text-wrap-style and not
     the shorthand text-wrap: the shorthand resets the nowrap of truncate,
     and long file names began to wrap instead of being cut with an ellipsis. */
  p {
    text-wrap-style: pretty;
  }

  /* The appearance of the cards: opacity only, without transform — a transform on
     a card creates a stacking context, and the Menu panel inside lost to the
     neighbouring tiles. The cascade only covers the first eight, the delay does not grow. */
  @keyframes card-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
  article {
    animation: card-in 240ms ease-out both;
  }
  /* The thumbnails in the grid take the full width of the tile without black
     bars: the frame is cut to 16/9, as previews do. In the preview dialog
     the player stays contain and shows the frame whole. */
  :global(.video-fill video) {
    object-fit: cover;
  }
  article:has([role="menu"]) {
    position: relative;
    z-index: 40;
  }
  @media (prefers-reduced-motion: reduce) {
    article {
      animation: none;
    }
  }
</style>

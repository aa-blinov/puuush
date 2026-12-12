---
target: everything in the gallery is not beautiful enough, have a look
total_score: 18
max_score: 36
na_heuristics: 10
p0_count: 0
p1_count: 4
target_identity: "file:E:\\pet\\puuush\\renderer\\gallery\\App.svelte"
target_fingerprint: "sha256:df541a9a79c7126d8ca1554690a53dc12e85ac8e41e06c8a46658940a9410d44"
target_path: "E:\\pet\\puuush\\renderer\\gallery\\App.svelte"
timestamp: 2026-11-19T17-05-22Z
slug: renderer-gallery-app-svelte
---
# Critique of the puuush gallery (v1.8.0, live window 1024×721, dark theme, EN)

Method: dual-agent (A: ses_e0b65dd26ffekVhHspCm2DLpFn · B: ses_e0b4215faffel5iN6WsD0z1ddz). The design review and the detector worked in isolation, one after another on one live window with the real files of the user: 21 cards. Screenshots: gallery-top.png, gallery-scrolled.png in the opencode\gallery-critique directory.

## Design health

| # | Heuristic | Score | The main thing |
|---|-----------|------|---------|
| 1 | Visibility of status | 2 | The result of an action is one line above the grid, it does not wipe itself; there is no progress |
| 2 | Match with the real world | 2 | Raw host keys in the metadata: "disk", "s3", "x0" |
| 3 | Control and freedom | 2 | "Move" has no undo; the errors have no button for the next step |
| 4 | Consistency | 2 | The filters are five separate Buttons instead of the SegmentedControl of the kit; "File gallery" in the tray against "Gallery" in the window |
| 5 | Prevention of errors | 2 | A card with a dead video shows the transports, which play nothing |
| 6 | Recognition instead of recall | 2 | The full names are hidden in a hover tooltip; the previews are squashed into a 3:2 box |
| 7 | Flexibility and speed | 1 | 122 tabs to walk through, no arrows, no search, no hotkeys |
| 8 | Aesthetics and minimalism | 2 | About a hundred bold caps action lines crowd out the content |
| 9 | Recovery from errors | 3 | Every failure is named with a word from the dictionary and in a live region, but all in one line at the top |
| 10 | Help | n/a | A tool window, it does not need help |

**Total: 18/36, the Acceptable band at the border with Poor.** The failure is not in the colours — the system holds up under measurement — but in the structure of the actions and in the keyboard.

## Verdict on specificity

**An authored frame, a shelf inside.** From the first second the window belongs to puuush: a warm gruvbox, not a single shadow at rest, the card held by the ground #3c3836 and the border #504945, one font (JetBrains Mono, even in the file names), the text itself is the button, the radius 6, the titlebar native. But inside the cards stands a shelf, transferable into any file manager without a change: a letterbox preview, the name, three marks, seven equal caps actions. The voice of the system lives in the frame and disappears in the content. Two loud violations: the video plays with the native transport of Chromium (the kit does not style the media controls, the transport is foreign and light); the filters are assembled from five buttons of 14px/700, although the settings solve the very same "one of N" task with the native SegmentedControl of the kit.

**Deterministic scan:** the only class of findings is straggler (6 occurrences, advisory): the word "here." breaks onto the last line of the tooltip in six cards; text-wrap is not assigned anywhere in the app or in the kit, the dictionaries do not bind the last word. There are no false positives. The console of the page was not watched by the subscriber — recorded as a limitation of the method, not as cleanliness.

## Where both views agreed

The ghosts. The review: 6 cards out of 21 (29% of the live grid) stand as empty boxes of 311×175 with a one-word mark and a verdict about the settings; the seventh box is a dead video transport without metadata. The detector, which had not seen the review, pointed at exactly those six cards (nth-of-type 15, 16, 18, 19, 20, 21) by the straggler in the same tooltip ui.gallery.fileMissing. Two independent methods, the same six cards — that is not a matter of taste, but a fact of the grid.

## Overall impression

The gallery is recognised as puuush at once — and there the warmth ends: a third of the grid stands as ghosts, the card has no primary action, and the keyboard is written out of the interface entirely. The biggest opportunity is one: give the card a single primary action and make the ghosts honest rows — this one movement heals both the hierarchy and 29% of the noise.

## What works

1. The words from the dictionaries and "the error is not silent": every branch of failure has its own line (loadFailed, unavailable, copyFailed, sameFolder, sourceRemains), a card without a file explains what to turn on in the settings. The third principle of the product is carried out right here.
2. Faithfulness to the system of flatness: not a single shadow at rest, one radius, one font in all the lines, the horizontal does not break (scrollWidth 1024 = clientWidth 1024), the titlebar native.
3. Honest states of the edges: separate lines for "empty" and "this category is empty", the loading with a word without skeletons, the file actions of the ghosts hidden by exists.

## Priority issues

1. **[P1] Seven equal caps actions on a card.** Measurement: 7 buttons of 28px/12px/700, in narrow cards they wrap into 3–4 rows; there is no primary action, the actions crowd out the name and the marks. Fix: the file and the link actions into two groups, the links on one line, the files in a folded tail. Command: /impeccable distill, then /impeccable quieter.
2. **[P1] The ghosts and the dead video.** 29% of the grid is empty boxes; a video without metadata draws a broken player (readyState 0, videoWidth 0). Fix: a file that has disappeared is compressed into a row with its own state, a dead video is shown with a mark. Command: /impeccable harden.
3. **[P1] The mouse as the only path.** 122 tabs to walk through, the arrows do not work, there is no search, no hotkeys, the window has no menu. Fix: a roving tabindex over the cards, Enter — the preview, the arrows — over the grid, a search line above the filters. Command: /impeccable harden.
4. **[P1] Distorted previews.** nativeImage.resize({width:480, height:320}) squashes every screenshot into 3:2; the class bg-bg does not exist in the kit on the preview container (there is only bg-canvas), the bars of object-contain are painted with the wrong ground. Fix: resize by one side, the class on bg-canvas. Command: /impeccable polish.
5. **[P2] Identity leaks.** Raw hosts in the metadata instead of the names from the dictionary; the language of the document is hardwired to Russian with English strings (all six html windows); the filters cut across the SegmentedControl; "File gallery" against "Gallery". Command: /impeccable clarify.

## Persona flags

**Alex (the power user):** 122 tabs, the card does not get the focus, the arrows do not work, there is no search, not even F5 for Refresh. He goes off to Explorer.
**Sam (a11y):** the document is declared Russian with English strings — the screen reader pronounces the English words with Russian rules; the preview dialog is opened with the open attribute without showModal(): it is not modal, the focus goes behind the scrim; the full names only in the title tooltip; the contrast of the marks 4.74:1 — AA, but the margin is 0.24; a change of the filter is not announced.
**Riley (the edges):** the filter can leave one card — a ragged tail of the grid; the names of the videos are cut, losing the hash tail that is what tells the neighbouring recordings apart; the ceiling of 50 files is silent; the black box of the dead video looks like a breakage, and not like a state.

## Small observations

- The result line does not wipe itself: "Link copied" hangs until the next action.
- The Close button in the preview hangs over the picture, and not under it.
- A GIF card loads the whole file when the grid opens.
- onProgress with done/copied reloads the whole grid after every upload: the cards under the cursor are redrawn.
- "disk" does not even go through hostLabel: it is a state, and not a host, there is no entry in the dictionary.
- The row of filters (14px/700/0.1em) is louder than its own system of marks (11px/500/0.12em).
- The selected filter is distinguished only by weight and colour; the ground of the segment is read at once, as in the settings.
- A file card for the sake of the one word "FILE" burns a box of 311×175 — about 40% of the area of the card.
- The full names only on hover: on the keyboard there is no way to see the hash tail.
- The light theme: ink-soft-light on surface-light 4.58:1 — close; the live window was measured in the dark one.

## Provocative questions

1. If 29% of the grid stands as ghosts — is the gallery a history of files or a history of their disappearances? Has a ghost earned a whole card?
2. The card has no primary action. What does it do in this window: forwarding? Then why does "Copy link" not take it entirely?
3. The tray knows how to raise a chip. Why does the only window with a history whisper the result in one line above the grid?

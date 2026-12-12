---
target: the settings window
total_score: 19
max_score: 32
na_heuristics: 7,10
p0_count: 3
p1_count: 2
target_identity: "file:/home/ubuntu/pet/puuush/src/settings.html"
target_fingerprint: "sha256:de6749cea2d9b7e5eea135ea4c1d6f1b2bc4906cd8817e46ffba6760584af62f"
target_path: /home/ubuntu/pet/puuush/src/settings.html
timestamp: 2026-10-18T07-16-44Z
slug: src-settings-html
---
# Interface critique: the puuush settings window

Method: dual-agent (A: verifier · B: verifier)

Total 19/32, the heuristics 7 and 10 are marked n/a.

## Design Specificity
Partly specific: the skeleton is shared, the layer is the product's. The window
contradicts the model of the product of three equal paths — the path "image
from the clipboard" is not represented in the settings, although the decision
about privacy is made exactly here.

Detector: 0 findings, but on static HTML only 2 rules out of 8 fire, so a zero
result proves almost nothing. Both evaluations counted the contrast
independently: placeholder #6c727c on #101115 = 3.90:1 against the AA
threshold of 4.5:1.

## Priority Issues
1. [P0] The window would lie about success on a refusal of the clipboard —
   settings.js:157,197. The fields copied and privacyDowngraded from
   main.js:211 are not read.
2. [P0] A refusal of IPC leaves "uploading…" forever — settings.js:154.
   uploadFile without try/catch, no recovery.
3. [P0] A crash at the start of a second instance — main.js:672.
   will-quit calls globalShortcut before app.whenReady.
4. [P1] Anxiety without a way out: the panel tells you to save again, and
   there is no "Save" button. The "Record" button does not record.
5. [P1] Not reachable from the keyboard: a history cell without tabindex and
   keydown, five of the seven labels are not bound to the fields, #status is
   not a live region.

## Strengths
- The breakage panel names the price of the error, not the fact of it
  (settings.html:145-150).
- A refused save is not masked, the values are rolled back (settings.js:19-32).
- The recording of a hotkey with the demand of a modifier is thought through
  better than typical.

## Missed steps
Rendering in a real Electron BrowserWindow, a real contextBridge from
preload.js, the scenarios of a region capture. Browser automation was
available and was used.

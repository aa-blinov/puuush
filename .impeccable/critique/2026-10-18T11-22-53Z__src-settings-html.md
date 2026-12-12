---
target: the settings window
total_score: 19
max_score: 32
na_heuristics: 7,10
p0_count: 1
p1_count: 4
iteration: 4
target_identity: "file:/home/ubuntu/pet/puuush/src/settings.html"
target_fingerprint: "sha256:f84320dcd8107412dc3379cc3b4c9d6d5c2ab746e5393aa9724e54f45fa5bcbb"
target_path: /home/ubuntu/pet/puuush/src/settings.html
timestamp: 2026-10-18T11-22-53Z
slug: src-settings-html
---
# Interface critique: the puuush settings window, iteration 4

Method: dual-agent (A: verifier · B: verifier), Nielsen's scale, maximum 32.

Total 19/32, it did not move. Check of the fixes: 13 confirmed, 2 partly,
1 not done — the breakage banner was not taken down, because clearBroken was
declared and never called.

Found and closed in iteration 4:
- nextTarget promised privacy on a clean install, where the server is not
  configured and the file goes to a public host. The indicator now reads the
  fields, not the value of the select, and updates on the fly while typing;
- clearBroken is called on a successful save: the banner and the error in the
  tray no longer live forever;
- if others hold the combination, the save says so and the field does not
  show an unapplied value as a working one;
- the server check applies the same rules as the real upload: the scheme of
  the address and a non-latin key are rejected before the network;
- a refused save before the check cancels the check, instead of putting a
  green next to a red;
- the manual paths are protected by a flag against parallel uploads;
- validateOwn was moved into upload.js and is reused by the upload and by the
  button.

The trend 19/32 three runs in a row with a falling number of P0: 3 -> 2 -> 1.
The score does not move, because every time a new layer of the same class of
defects is uncovered in the delivery path, and not new surfaces.

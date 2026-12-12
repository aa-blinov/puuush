# Changelog

## 1.10.0

- The whole repository speaks English: the comments in the code, the
  changelog, the server guide, the workflows, the test names. The interface
  was already bilingual; now everything around it is English too, and Russian
  is only what the language switch in the settings offers.
- The screenshots are English. `npm run shots` takes every picture in
  English, and the Russian one is not taken at all: a second picture in
  another language only says that the app can be translated, which the
  switch in the settings already says. The mock screen behind the region
  picker is English for the same reason.
- The recording frame and panel had Russian titles and buttons that bypassed
  the dictionary. They read the words from `src/locales/*.json` now, like
  every other window.
- The recording page had two Russian error messages that reached the user
  even in English. They are dictionary keys now.
- The screenshots showed hotkeys that no longer exist. They show the real
  defaults: Ctrl+Shift+S, Ctrl+Shift+P and Ctrl+Shift+M.
- The documentation was brought up to date with the code: the architecture
  guide still described a window with a hand-drawn titlebar, the fallback
  order left out S3, the README named two test files out of three and never
  mentioned the editor, and the site promised a recording hotkey that had
  been changed.
- The Electron checks were flaky: about one run in four fell. Reading
  webContents of a destroyed window throws synchronously, before there is a
  promise to catch, and the count of the picker windows did not wait for
  the last screen. Both are fixed.
- The package description says what the app is: a screenshot of a screen
  region, the upload and the link in the clipboard, with an Electron client
  and an own server on Node.

### Unreleased before this release

- Settings: the sections now follow the order of work (hotkey, recording,
  where to upload, upload check, behaviour, language), the section headings and
  field labels are aligned to the left, and the headings are not in caps.
- Screenshot editor: after picking a region a window opens with a pen, a
  highlighter, a line, an arrow, a rectangle, an ellipse, text, numbered steps,
  a mosaic over secrets and a crop. There is undo and redo, moving the marks,
  zoom, and a key for every tool. Enter sends, Ctrl+C puts the picture in the
  clipboard, Esc discards the shot. It can be turned off in the settings.
- The own server's write key and the S3 keys are kept in `settings.json`
  encrypted with the facilities of the OS (DPAPI, Keychain, libsecret); where
  there is no encryption, the previous plain text stays. Old files are
  encrypted on the first save.
- ESLint (`npm run lint`) is part of `npm run check`; the window chrome moved
  out of `main.js` into `window-chrome.js`.
- The in-app recording check passes again: on the first run the settings
  window was already open, and it waited for an event that never comes; the
  frame and the player waits were brought in line with the current design.
- New check `shoot-editor-check`: hotkey, region pick, editor, upload to the
  own server, cancel, and the mode without the editor.
- CI runs the build, the checks and the tests on Windows and macOS as well.

## 1.9.0

- The interface is built on the current monos-ui 3.5.3 (it was 1.3.1): the
  theme follows the system through `data-mode="system"` without a script of
  its own, the font is Medeo Mono from the kit instead of its own JetBrains
  files, and the window titlebar is a dark overlay in the colour of the theme.
- The settings and the gallery moved onto the components of the kit where
  they used to have blocks of their own: messages are `Notice`, keys are
  `PasswordField`, the gallery preview is a `Modal` with a `VideoPlayer`, the
  gallery loading is a `Skeleton`, the cards are `Card`, the actions are
  `Menu`, the lists are `List`, the pages are `Container`, and the recording
  panel is `IconButton`.
- The recording panel and frame, the "in the clipboard" chip and the site were
  brought onto the tokens and the palette of the kit: one radius, roles
  instead of named colours, and colours that follow the system theme.
- The region can now be picked with the keyboard: the arrows move the frame,
  Shift+arrows change the size, Alt moves it by a pixel, Enter confirms.
- A UX audit across the whole app: keyboard copying in the gallery, actions in
  the preview, a sticky settings status, warning/error toasts instead of quiet
  failures, a confirmation for clearing the history, a theme setting, an
  optional hotkey for pausing the recording, and a hotkey dialog.
- The gallery shows the whole history (the thumbnails are the most recent
  fifty, beyond that the files are served by the local server), the expiry of
  temporary links is visible on the cards, and the default language follows
  the system locale.

## 1.8.2

- All three hotkeys default to Ctrl+Shift and are pressed with one hand: the
  screenshot is Ctrl+Shift+S, the picture to the clipboard is Ctrl+Shift+P,
  the screen recording is Ctrl+Shift+M. The recording used to sit on
  Ctrl+Shift+R — a hard page reload in Chrome — and the picture and the
  recording on Ctrl+Alt, which on Windows collides with AltGr. The old values
  migrate themselves from settings.json.
- The sections of the settings window became cards: a surface, a hairline
  border and a soft shadow instead of a divider line, and the hotkey fields
  are centred.

## 1.8.1

- The gallery card got a primary action: "Copy link", and the file without
  one. The other actions moved into a folded "More" tail: before, seven
  equal buttons wrapped into three rows and crowded out the file name.
- Files that have disappeared from the disk no longer stand as empty cards:
  they are collected into rows below the grid, with one hint instead of six.
  Before, a third of the grid was taken by boxes for the sake of one word of
  state.
- The gallery got a search by name and a keyboard: the arrows walk the grid,
  Enter opens the preview, and the tab flow holds one card, not a hundred and
  twenty-two.
- The filters became the kit's segmented control, like the language switch in
  the settings.
- The thumbnails are not squashed into 3:2: the long side is cut, and the
  proportion of the shot is kept. The background of the preview uses a real
  canvas token, and the native video transport is tinted to the surface of
  the window.
- The hosts in the metadata are shown with words from the dictionary, not
  with internal keys; the language of the document follows the language of
  the strings, and the screen reader no longer pronounces English words with
  Russian rules; the window is called "File gallery", like the item in the
  tray.
- The result line wipes itself, closing the preview sits below the frame,
  and the preview itself became a real modal dialog: the focus does not go
  behind the scrim.

## 1.8.0

- S3/MinIO added as a first-class upload target: the address, the bucket, the
  region and the keys are configured in the same section as the own server,
  and the link is built from the public address of the bucket — an empty field
  means "the address together with the bucket". The AWS Signature Version 4
  request signature is computed on this machine without dependencies: the
  secret does not travel over the wire, only the signature goes into the
  header, and the key ends up neither in the link nor in the proxy log.
- The file goes into the bucket with its real content type, so the link
  opens as a picture or a video right in the browser instead of downloading.
  The object key is a dated folder with a random tail on top of the
  transliterated name: equal names do not overwrite each other.
- In the "auto" mode the bucket is tried after the own server and before the
  public hosts: a failure of both is visible as a privacy downgrade, and a
  working bucket is not counted as one. The "S3 only" mode fails the upload
  instead of quietly sending the file to the public internet.
- The speed test now measures the bucket with a real upload and a link
  check: a green row for a private bucket whose link does not open is
  impossible.
- Large recordings go into the bucket as a stream from the disk with an
  UNSIGNED-PAYLOAD signature, as they do to the own server: a meeting
  recording is not read into memory in one piece.
- Open http for a bucket is allowed only at home: loopback and private
  networks for a local MinIO, a public address requires https.

## 1.7.4

- The history lives only in the gallery; the repeated list was removed from
  the settings.
- The version of the application is shown in the settings next to the
  gallery button.
- The titlebars of the system windows of the settings and the gallery are
  localised and are no longer overwritten by the common page title.
- The actions in the settings are aligned to the right, the decorative dots
  are replaced by text statuses, and the dots were removed from the app sign.
- The settings header uses the width of the page, not a narrow column.

## 1.7.3

- The settings and the gallery use the native Electron frame: Windows shows
  the puuush icon and its own window buttons, and the whole top strip drags
  the window.
- The gallery reads the local capture folder and the upload history.
  Screenshots and GIFs are visible in cards, and WebM and other videos play
  right there.
- The outer scroll of the page is hidden: a long window scrolls as one
  canvas.

## 1.7.2

- The settings and gallery windows got the native Electron frame. The top
  strip drags the window, and the window buttons and the app icon belong to
  the system; the interface no longer draws its own header over it.
- The tray got a separate "File gallery" action. In the gallery you can
  preview saved screenshots and recordings, copy a file or a link, open or
  show a file in its folder, save a copy, or move the file.
- The gallery loads a page built by Vite, so Electron does not try to read
  the source module through `file://` and does not block it with CORS.
- The vertical rhythm of the form was brought to the Monos UI scale: 32
  points before the separator, 24 after it and 16 to the content. A Separator
  from the kit stands between the sections, so there is one line and it does
  not argue with the other borders.
- The fields, the hints and the groups of settings got equal indents. In the
  own server block the address, the key and the actions stand on separate
  rows and do not squeeze on a narrow window.

## 1.7.1

- The settings window no longer draws the native Windows header. It has its
  own header in the theme of the application: you can drag the window by it, a
  double click maximizes it, and three buttons minimize, maximize or restore
  and close.
- The native menu of the window is hidden, the size of the window still
  changes at the edges, and the header buttons act exactly on the window the
  call came from.

## 1.7.0

- The screenshot and the recording are now configured separately. The
  screenshot has the modes "link" and "picture to the clipboard", the
  recording has "link", "file to the clipboard" and "file on the disk". In
  the last two modes there is no link: the recording is ready to paste into a
  chat straight away, or it stays in the screenshots folder.
- While a file is uploading, the icon in the tray shows work. The counter of
  uploads is shared: a screenshot and a long recording can go at the same
  time, and the end of one upload does not switch off the indicator of the
  other.
- A recording can start from a selected region, not only from a whole screen
  or from all monitors at once. The region is picked with the same frame as a
  screenshot, before the recording starts.
- Added a silent GIF at 30 or 60 frames per second. The encoder is our own,
  without ffmpeg and without external dependencies. At 30 frames the width
  goes up to 1600 points, at 60 up to 960: that lets the encoder keep up
  instead of turning the recording into a slideshow. The frame delays are
  taken from real time, so slow encoding does not stretch the GIF by extra
  minutes.
- In the GIF mode the microphone and system sound settings are hidden: this
  format has no sound, and the extra switches only confused.

## 1.6.0

- There are more cloud hosts: catbox, litterbox (up to 1 GB, 72 hours),
  x0.at, uguu and pomf2. Each has its own file limit, and a file over the
  limit is skipped with a clear reason instead of being sent blindly.
- The settings got a speed test: it uploads a small file to every cloud host
  from this machine, shows the time and puts the fast ones first. The latency
  depends on the region, and the "fast" host cannot be guessed in advance.
- A host that failed recently is skipped for five minutes: otherwise every
  screenshot would wait for the slow failure again.
- The end of a recording is no longer lost: the last chunk of MediaRecorder
  arrives after the "stop" command, and the file was closed before that chunk
  had time to reach the disk. Now the recording waits for the final chunk,
  and the chunks go to the main process with an acknowledgement and back
  pressure.
- Leaving the application during a recording first stops it and saves the
  file. Before, closing the recording window counted as a failure and the
  unfinished WebM was deleted — a meeting was lost because someone pressed
  "quit".
- The speed test now checks the link itself, not only the fact of the
  upload: a host that took the file and gave a broken link does not get into
  the fast ones.
- Added a separate system sound check without a microphone: it confirms that
  on Windows the loopback track reaches the WebM.
- Fixed the "Object has been destroyed" crash: the selection window closed
  before its answer came back from IPC, and touching the already destroyed
  window threw a modal error over the whole screen. The handler now compares
  the numeric id of the sender, not the window object, and does not crash if
  the window managed to close.
- The recording no longer holds the start call until it ends: the button in
  the settings and the hotkey get control straight away, and the recording
  can be stopped with the same hotkey. Before, the "Record" button stayed
  busy for the whole hour, and the second press did not stop the recording.
- The recording settings can choose the screen under the pointer, a specific
  monitor, or all monitors in one frame. The default is the screen under the
  pointer: three monitors in one frame are expensive to encode, and the text
  on them is unreadable.
- The microphone and the system sound are explicitly joined into one track,
  and the recording page tells the main process how many sources went in. The
  check fails if the loopback was lost on Windows and only the microphone was
  left.
- The recording frame is scaled to a width of at most 2560 points, and the
  bitrate is computed from the size of the frame: a meeting recording runs
  evenly and takes no extra.
- The limits of the server were raised for meeting recordings: 4 GB per file
  and 20 GB for the storage instead of 64 MB and 2 GB, which cut the first
  long meeting short.
- The screenshot and the recording are uploaded in different queues: a
  screenshot taken while a long meeting is uploading does not wait for it and
  gets its link at once.
- The local share closes together with the application and does not grow
  without a limit.
- The local link understands Range: a meeting recording can be seeked instead
  of pulled from the beginning again.
- The region screenshot is taken right after the person released the mouse.
  Before, after the drag you still had to press Enter, and it read as "the
  selection did not work".
- The selection window opens on all screens at once. Before it opened only on
  the one where the pointer was, and there was nothing to pick on the second
  monitor: the person dragged the frame where they were looking, and the
  application waited for it on another screen. The matching of a source to a
  screen became softer: when the identifiers did not match, the application
  used to crash, and the screenshot did not work on the second monitor at all.
- Screen recording with sound. A new hotkey `Ctrl+Shift+R` (`Cmd+Shift+R`),
  and the same one starts and stops the recording. The screen under the
  pointer is written (all screens — behind a checkbox), the microphone and,
  on Windows, the system sound: all of it in one WebM file with the
  synchronisation done by the browser. The file goes to the server the same
  way a screenshot does.
- Files over 8 MB go as a stream instead of being built in memory in one
  piece: a meeting recording weighs hundreds of megabytes, and two copies of
  it in memory would empty the machine. The own server takes such a file
  straight to the disk, not through a buffer.
- The server no longer cuts a long upload after five minutes (that was the
  factory setting of Node): a meeting has up to two hours, not five minutes.
  The "file too large" error now names the real video limit, not 64 MB.
- The file limit depends on what the file is: a meeting recording weighs
  more than a screenshot, and it has a separate limit in gigabytes.
- While the application is open, an uploaded file is also served over a short
  local link: it is already on the disk, and the link does not depend on the
  lifetime of the cloud.
- Capture speed: the screenshots of all screens are taken in one
  `desktopCapturer` call instead of a call per screen. On three monitors
  this is 530 ms instead of 1700 ms.

- The recording is visible: while it runs, a red frame with a chip burns
  around the recorded screen, and a panel with a timer hangs at the bottom.
  The frame does not get into the recording itself (the window is excluded
  from the capture), takes no mouse and does not take the focus. Before,
  pressing the hotkey and not understanding whether anything had started and
  which screen was being written was an ordinary thing.
- The recording panel has pause and stop, and the chip on the frame changes
  to "Paused". The same item appeared in the tray menu. On a pause the time
  does not grow and the chunks of the file are not written.
- The icon in the tray blinks with a red dot while a recording runs, and
  returns to the ordinary one after it stops.
- A left click on the icon in the tray opens the menu. Before it did
  nothing, and the application looked frozen: the menu opened only with the
  right button.
- Where to put the finished recording is chosen in the settings: to the cloud
  with the link in the clipboard, only as a file on the disk, or both. With
  "only on the disk" there is no link at all, and the path is shown in the
  notification.
- The microphone is written without Chromium's processing: echo
  cancellation, noise suppression and automatic gain are off, otherwise the
  quiet parts were cut and the voice sounded squeezed. A microphone gain
  setting was added (100, 150, 200%), and the sound is encoded at 160 kbps
  instead of 128.
- The region selection window is no longer cut at the bottom by the height of
  the taskbar: the size is set explicitly. The bottom 48 points of the screen
  used to be impossible to select, and the recording frame did not reach the
  edge.
## 1.5.0

- When the link or the picture landed in the clipboard, a chip saying "Link
  copied" or "Image in the clipboard" appears in the corner of the screen
  for a couple of seconds. A system notification was no good for it: on
  Windows the "do not disturb" mode silences it, and the person could not
  tell whether it was already safe to paste. The chip takes no focus, passes
  the mouse through and disappears on its own. The system notification stayed
  for the case when the clipboard is busy and the link has to be taken by
  hand.

## 1.4.1

- Selecting a region with the mouse did not work at all: the dimming before
  the drag lay over the screenshot and intercepted the click, so the frame
  never started and only the space bar worked. The dimming and the frame now
  pass the mouse through. Before, the checks sent the events straight into
  the picture and went around this; the new check `mouse-drag-check` drags
  the frame with a real input.
- The native dragging of the backdrop picture (on Windows it cut the drag
  short) is turned off.
- The selection window appears faster: the backdrop is encoded as JPEG
  instead of PNG, which is several times faster on big screens, and the frame
  is redrawn no more than once per frame. The crop still comes from the
  original screenshot without loss.

## 1.4.0

- The hotkey field in the settings window takes the key by its physical code,
  not by the character: on a Russian layout `Ctrl+Shift+S` no longer turns
  into "Ы", `Shift+1` into "!", and `Option+S` on macOS into "ß". A key that
  is not in the Electron accelerators is ignored.
- A new combination that is taken no longer leaves the previous one without
  a hotkey: the old one stays on disk, it is taken again, the window shows it
  in the field and says that the new one is taken.
- A single Shift does not count as a modifier: `Shift+A` would take the
  capital A away from every application. The hint in the window was fixed.
- The upload of a large file on a slow line is no longer cut by a common
  limit of 60 seconds: the limit grows by a second for every 200 KB of body,
  but not more than ten minutes.
- The file name in the multipart goes through `safeName`: a quote or a line
  break in the name no longer breaks the request body, and Cyrillic does not
  go into the header.
- A response that is not JSON with a 200 code (a proxy stub) from the own
  server and the hosts gives a clear error instead of "Unexpected token '<'",
  and a failure of the own server is marked as a failure of the own server.
- A path to a folder instead of a file gives "not a file", not EISDIR.
- The hint under the key in the "own server only" mode does not promise an
  outside host.
- A file dropped into the settings window outside the drop zone no longer
  turns the window into a file viewer; navigation is forbidden in the
  settings and the selection window. Several dropped files are uploaded one
  after another, not only the first.
- The reason of a broken settings file is stored as a key and translated
  when it is shown: the banner no longer stays in the language of the moment
  of reading and changes together with the language.
- New setting "Start at login" (macOS and Windows).
- Server: the files `.html`, `.htm`, `.xhtml`, `.svg`, `.js`, `.mjs` are
  stored as `.txt` with the type `text/plain`, so that an executable page
  does not open on the domain of the server.

## 1.3.0

- A taken hotkey no longer opens the settings window by itself: an
  application without a main window must not pop up on the screen unasked.
  The reason is visible in the tray, in the notification and in the settings
  window, if it is already open.
- The settings do not accept a value that cannot be read back: an unknown
  host, a language, a foreign key or the wrong type. Before, such a record
  declared the file broken and blocked the uploads.
- An upload error from a hotkey is shown in one notification, not two.
- Server: the proxy network is set by `edge_prefix` in the config, not by a
  constant in the code, and the addresses `::ffff:172.40.0.x` are recognised.
- Code: `main.js` is a quarter shorter, the command line, `--selftest` and
  the hotkey parsing moved into `cli.js`, `selftest.js`, `hotkey.js`. Dead
  code was removed. The build dependencies were updated, `npm audit` on the
  runtime dependencies is clean.

## 1.2.1

- The limits when reading the answer of a host counted the chunks, not the
  bytes. The link check, which should read only the first bytes and not the
  whole file, actually took almost the whole answer, and the common limit of
  2 MB never triggered at all. Now both count bytes.
- The "the settings were not read" sign no longer sticks. Before, a file
  fixed by hand kept blocking the uploads until a restart.

## 1.2.0

- A second combination, `Ctrl+Alt+S` (on macOS `Cmd+Alt+S`): a screenshot of
  a region goes into the clipboard as a picture and uploads nothing. It is
  set in the settings next to the main one, and the item is in the tray too.
  The two combinations cannot be the same.
- The hint in the region selection window no longer lies on the menu bar of
  macOS: the offset is counted from the work area of the screen, not from the
  edge of the screen.
- On macOS the first click on the selection window reaches the page.
  Before, if the window was not active, the first drag of the frame could
  silently not start.
- The clipboard moved to the promises of Electron 44. The link check
  compared a promise with a link, so every link was declared not to have
  reached the clipboard, though it did. "Image from the clipboard" did not
  find the picture either. The check `test/electron/clipboard-check.js` is
  part of `npm run test:electron`.
- The folder for the screenshots is checked before the save. If it cannot be
  written to, or the path runs into a file, the settings do not accept it and
  say why, and the field returns to the previous folder. Before, a bad path
  broke the very first screenshot. A nested folder is created by itself,
  `~` is expanded on Windows as well.
- The file name of the screenshot now has milliseconds. Two screenshots in
  the same second no longer overwrite each other in the folder, if local
  copies are kept.

## 1.1.2

- A release appeared: a tag of `v*` builds the installers for Linux, macOS
  and Windows and publishes them in Releases. Before, the tag `v1.0.0` was
  there, and there was no release on GitHub: there was nothing to install.
- The site appeared: [aa-blinov.github.io/puuush](https://aa-blinov.github.io/puuush/).
  Plain HTML and CSS in the `site/` directory, published by the `pages.yml`
  workflow. The pictures are taken by `npm run shots` together with the
  pictures for the README.
- The interface was translated into two languages: English and Russian.
  English by default, Russian turned on in the settings; the choice covers
  the tray, the notifications, the command line and both windows. The words
  live in `src/locales/*.json` and are read by the same files by the main
  process and by the windows.
- The own server is now called `own`, and not "own box": the main process
  used to learn of its failure by a match in the text, and with the
  translation the text stopped being a reliable sign. The failure is marked
  on the error itself.
- The interface was moved onto the [monos-ui](https://github.com/aa-blinov/monos-ui)
  kit: the settings and the region selection windows are built on Svelte 4
  and Tailwind, and the components, the tokens and the themes come from the
  kit. The windows have no CSS of their own any more.
- The build of the interface was added to `npm start`, to the installer build
  and to CI. The built windows live in `src/renderer/` and do not go into the
  repository.
- `npm run shots` re-takes the screenshots for the README with a real
  Chromium.
- The check of the settings window (`test/electron/settings-window-check.js`):
  the window opens for real, and it is checked that the chosen value is
  written to the disk.
- The server is packed into Docker: `server/Dockerfile` and
  `docker-compose.yml`, the steps are in `server/README.md`.
- The settings and the region selection windows were moved onto a neutral
  system. The arrow of `select` is its own, the theme follows the OS. The
  system is described in `DESIGN.md`.
- The trust of `X-Real-IP` was narrowed to the network `172.40.0.0/24`, as
  the docs say. Before, the whole `172.40.0.0/16` was accepted.
- The build got a desktop name: without it the window did not bind to the
  `.desktop`, and the taskbar showed "Electron" instead of puuush.
- The DMG for Intel was built with a tail after the UDIF trailer, and macOS
  could not open it: "cannot be extracted on this device". The reason was in
  the build config: the mac image had both architectures, and the command
  line flag stopped deciding what exactly to build. Every job built both
  DMGs, and the release got a build made on a foreign machine. Now every job
  builds only its own architecture, and the image is checked after the
  build: the UDIF trailer must be the last 512 bytes of the file, otherwise
  the image does not mount.
- The application on macOS was built without a signature at all, and on
  Apple silicon its kernel does not run it: macOS called it "the
  application is damaged". electron-builder without a Developer ID
  certificate skips the signature instead of doing an ad-hoc one, and on
  Apple silicon that is not enough. Now there is an ad-hoc signature, and
  the hardened runtime is off: under an ad-hoc signature it checks the
  libraries and rejects Electron itself. Both checks live in CI, so that a
  broken image or an unsigned application does not reach a person.
- The release notes, the README and the site say how to open the application
  without a Developer ID signature: clear the quarantine off the image with
  one command, or open the application with the right mouse button. The
  build chooses the signature by itself: there is a certificate in the
  secrets — a real signature and a notification, there is none — ad-hoc.

## 1.0.0

The first public release.

- The client on Electron: the tray, a global hotkey, the selection of a
  region with its own transparent window over the screen capture.
- The upload to catbox, pomf2, uguu or the own server. Every link is checked
  with a real request, and on a refusal of a host the application goes to
  the next one.
- The server on Node without dependencies: the intake at `POST /v1/uploads`,
  the ledger, the cleanup by age and by quotas. Caddy does the serving.
- The build for macOS, Windows and Linux in GitHub Actions on the runner of
  each OS.
- `npm test` and `--selftest`: a check of the client and the server without a
  person taking part.

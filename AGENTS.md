# AGENTS.md — agent context for `puuush`

An Electron app that screenshots a region of the screen or records a video or
GIF, uploads the result and puts the link, image or file in the clipboard. It
lives in the tray and has no main window, and it ships with its own upload
server.

This file is what you need to work on the project without reading all of it.

## Run / build / test

```bash
npm ci          # install
npm start       # run the app
npm run cli     # run the app from the command line
npm test              # the Node test runner, two files
npm run lint          # ESLint: undefined names and dead code, no style rules
npm run check         # build the windows, lint, svelte-check, the tests
npm run test:electron # the checks that need a real Electron window
npm run build:renderer # build the two windows from renderer/
npm run shots         # re-take the screenshots in the README (English only)
npm run icons         # re-render the icons from assets/icon.svg
npm run dist          # build for macOS, Windows and Linux
npm run dist:linux    # build one platform
npm run release:notes 1.1.0  # the release notes of a version
```

Node 22 and Electron 44. The app itself has one build step: the two windows
are built from `renderer/` into `src/renderer/` by Vite, and the built files
stay out of git. Every step that starts the app or packs it builds the
windows first, and `npm run check` is what CI runs.

## Where things live

| Path | What it holds |
| --- | --- |
| `src/main.js` | The tray, the global hotkey, the region picker, the settings window. The only file that touches Electron's `app`. |
| `src/cli.js`, `src/selftest.js` | `--cli` and `--selftest`. Both get what they need from `main.js` as arguments, none touches the tray itself. |
| `src/toast.js` | The corner popup "copied to the clipboard". No focus, no mouse, gone in a few seconds; not a main window. |
| `src/hotkey.js` | Hotkey string parsing. Pure. |
| `src/editor.js`, `src/preload-editor.js` | The screenshot editor window. It returns an action and writes the edited PNG over the shot; it never uploads. |
| `src/window-chrome.js` | Built pages, window background and themed titlebar overlay, shared by settings, gallery and editor. |
| `src/capture.js` | The screen capture and the crop. Knows about display scaling, nothing else. |
| `src/clipboard.js` | The clipboard: text, the picture out of it, the picture into it. Asynchronous in Electron 44, so every call is awaited. |
| `src/upload.js` | The upload targets, the fallback order, the file name rules. Knows nothing about Electron. |
| `src/recorder.js` | The recording session: streams, screen or region bounds, WebM/GIF file on disk, pause and stop. |
| `src/recording-chrome.js` | The red recording frame and the timer/pause/stop panel, excluded from the capture. |
| `src/local-server.js` | The local share: the file is already on disk, and this serves it while the app is open. |
| `src/store.js` | The settings file, and what happens when it cannot be read. |
| `src/preload-overlay.js` | The region picker's preload. The picker is a separate window. |
| `renderer/` | The sources of the settings, region picker and recording chrome, plus the recorder page and GIF encoder. Svelte 4, Tailwind and the monos-ui kit. |
| `src/renderer/` | The built windows. Not in git; built by `npm run build:renderer`. |
| `server/index.js` | The upload receiver. `node:http` and nothing else, on purpose. |
| `server/config.example.json` | The server configuration, with the values filled in. |
| `server/puuush-server.service` | The systemd unit the server runs under. |
| `test/electron/` | The checks that need a real Electron window. |
| `assets/` | The icons, and the tray images. |
| `site/` | The published site. It is plain HTML and CSS, and GitHub Pages serves it as it is. |

## Releases

A tag of `v*` builds the installers for all three platforms and publishes them
on the releases page. The workflow is `.github/workflows/release.yml`: it
checks the tag against the version in `package.json`, builds on the runner of
each platform (electron-builder cannot cross-build), and publishes the files
with the matching section of `CHANGELOG.md` as the body.

## Traps

- **The version in the tag and in package.json must match.** The workflow
  checks this itself and stops if they have drifted apart: a release with
  somebody else's number is worse than no release at all.
- **The build runs natively on its own OS.** A `.dmg` is built only on
  macOS, and an `.exe` only on Windows, and both macOS architectures — on
  their own runners. electron-builder cannot cross-build.
- **There is a signature only on the builds somebody signed.** Right now
  there is none: macOS will ask about an unknown developer, Windows about
  SmartScreen, and both times it is cleared with one click. An auto-update
  without a signature will not arrive, which is why there is no auto-update.

- **The windows are built, and the build is not optional.** `src/renderer/`
  is not in git. A change to `renderer/` without a build leaves the app
  showing the previous windows, and a packaging run without the build leaves
  the package without any windows at all.
- **The kit is not on npm.** It is installed from its repository, and
  `npm ci` fetches it from there. Its components are Svelte sources, so the
  Tailwind config has to scan `node_modules/@monos/ui/src/**/*.{svelte,js}`
  as well (the kit's `.js` helpers carry class names too), or the classes of
  the components never reach the stylesheet.
- **A preload in a sandboxed window cannot read the disk.** It gets
  `electron` and a handful of Node modules, and nothing else. Data for the
  renderer comes over IPC.
- **The words of the interface live in two dictionaries.**
  `src/locales/en.json` and `src/locales/ru.json`, and both the main process
  and the windows read them. A new word goes into both files: the checks in
  the tests take the text from the dictionary rather than writing it by hand.
- **The default language follows the system locale**: a Russian system gets
  Russian, the others get English; the choice in the settings overrides it.
  The choice lies in `settings.json` next to everything else, and the main
  process switches the language on the fly when a window changes it.
- **The site lies in `site/` and publishes itself.** It is plain HTML and
  CSS without a build: the `pages.yml` workflow serves the `site/` directory
  as it is. The pictures for the site are taken by `npm run shots` together
  with the pictures for the README, and they live in `site/media/`.
- **The screenshots are English.** `npm run shots` takes every picture in
  English, and it does not take a Russian one any more. English is the
  default language of the application, and a second picture in another
  language only says that the app can be translated — which the language
  switch in the settings already says. The mock screen behind the region
  picker is English for the same reason: a Russian word in the picture would
  be read as part of the product.
- **The own server is called `own` inside.** It used to be called "own box",
  and the main process learned of its failure by a match in the text. With
  the translation the text stopped being a reliable sign, and the failure is
  now marked on the error itself.

- **The crop is in device pixels, not pointer pixels.** `display.scaleFactor`
  is the wrong number on some setups, and `src/capture.js` says so in a
  comment near the top. The frame is cut from the original capture, so a
  Retina display keeps its resolution. Get this wrong and a Retina screenshot
  comes out at half size, cropped to the wrong area.
- **The key travels in the `Authorization` header.** Putting it in the URL
  puts it in the access log of every proxy in front of the server, in plain
  text. The header is the only place it goes.
- **The server has no dependencies, and that is a rule.** It runs on `node:http`
  because the host already has Node 22 and an update is a file copy and a
  `systemctl restart`. Adding a dependency breaks the update procedure.
- **Caddy serves the files, the Node process does not.** The Node process
  accepts uploads and keeps the ledger. Caddy already serves everything else
  on that machine, and a second server in the hot path only makes it slower.
- **The upload order is the fallback order.** The configured server is tried
  first, then the cloud hosts in the order measured by the speed test, and
  x0.at, uguu, pomf2, catbox, litterbox by default. A candidate that answers
  with a broken link is not a candidate, and the next one is tried.
- **Cloud latency is regional.** The speed test uploads a small file to every
  cloud host from this machine and saves the working order in `hostOrder`.
  Do not hard-code a "fastest" host: it is different in different countries.
- **Every host has a file limit.** A file over a host's `max` is skipped with
  the reason, not sent to fail after a long upload. A host that failed
  recently is skipped for five minutes.
- **A big file goes as a stream.** Over 8 MiB the body is not built in memory:
  the head, the file from the disk and the tail go to the socket in turn. The
  own server takes a big file straight to disk the same way. A recording of a
  meeting is hundreds of megabytes, and two copies of it in RAM would be a
  problem on any ordinary machine.
- **A video recording is one WebM file.** Video and the mixed audio track come
  from the same MediaRecorder. The microphone and the Windows loopback device
  are joined in Web Audio and checked by source count before the file starts.
  GIF takes a separate path and has no audio at all.
- **GIF is encoded on the recording page.** `renderer/recorder/gif.js` builds a
  6x7x6 palette per frame and writes GIF89a directly: there is no ffmpeg and no
  second native dependency. The direct palette index and typed-array LZW
  dictionary are what keep 30 and 60 fps usable; going back to a nearest-colour
  scan over all 256 palette entries makes the encoder fall far below the
  selected frame rate. The width caps are 1600 for 30 fps and 960 for 60.
- **The recording takes one chosen screen or region by default.**
  `recordArea` is `screen`, `region` or `all`; for `screen`, `recordScreen` is
  `cursor`, `all` or a display id, and an unknown id falls back to the pointer.
  The video frame is scaled to at most 2560 pixels wide. Three monitors in one
  frame are expensive to encode and unreadable, so all screens is a choice, not
  the default.
- **The client marks its own uploads.** The first bytes of the file are a
  random marker, and the server recognises it. That is how the server tells
  its own files from a file somebody else posted, and it is what lets the
  "own server only" mode work.
- **A picker window may answer after it is closed.** Every screen has its own
  picker, and choosing on one closes the rest. The IPC handler compares the
  numeric sender id, never `win.webContents`: touching a destroyed window
  throws "Object has been destroyed" and Electron shows a modal error over
  the whole desktop.
- **Recording chrome is excluded from the capture on purpose.** The frame and
  the panel call `setContentProtection(true)`: on Windows that is
  WDA_EXCLUDEFROMCAPTURE, so they are visible on the monitor and absent from
  the recording. Removing the call puts a red border into every video.
- **A frameless window is clamped to the work area.** Without
  `setResizable(true)` around `setBounds`, Windows shaves the taskbar height
  off the window, and the bottom of the screen is left uncovered. This applies
  both to the recording frame and to the region picker.
- **The panel talks back over its own channel.** `recording-chrome.js` owns
  `puuush:chrome-action` while a recording runs and removes the listener with
  the windows; main.js must not listen to it as well, or every click is
  handled twice.
- **Tray states have a priority.** A running recording blinks red; an upload
  shows the busy icon only when no recording is active. `uploadsInFlight` is a
  counter, not a boolean, because a screenshot and a long video may upload at
  the same time.
- **File names are transliterated.** Cyrillic in a name becomes Latin, and
  anything that does not survive the transliteration becomes a hash tail. A
  name that cannot be encoded cannot be stored.

- **Settings and gallery keep the native frame with a themed titlebar
  overlay.** Windows draws the caption buttons; the strip is tinted to the
  theme background (`titleBarOverlay` in main.js, recoloured when the
  system theme changes), because the native caption colour is the system
  accent and reads as a foreign light band over the dark theme. A fixed
  `.window-drag` strip at the top moves the window. The windows call
  `setMenu(null)` and hide the menu bar; do not put a web titlebar in front
  of the overlay.

- **Secrets are encrypted in `settings.json`.** `own.write_key` and the S3
  keys go through `safeStorage` in `store.js` (`enc:v1:` prefix). The test
  shims of `electron` have no `safeStorage`, so the code treats it as
  optional. Do not read the file around `getSettings()`.
- **The editor works in snapshot pixels.** `renderer/editor/engine.js` keeps
  shapes in the coordinates of the image and scales stroke width with
  `unit()`, so a Retina shot is not annotated with hairlines. The pixelate
  tool flattens into the exported PNG; it is not a reversible overlay.

## Style / safety rails

- **No dependencies in `server/`.** The whole point of the server is that it
  updates by copying one file.
- **The key never goes in a URL.**
- **Do not add a main window.** The app is a tray app. A window that shows
  up unasked is a bug.
- **Comments explain why, never what.** The comments in this codebase are
  unusually good on this point. Keep them that way.

## Where the product truth lives

`PRODUCT.md` holds it. Read it before changing the behaviour of the app, and
write the change there when the behaviour changes.

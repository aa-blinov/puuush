# puuush

Screenshot a region of the screen, upload it, and get the link in your
clipboard. Press the hotkey, drag a frame, release the mouse, and the link is
already in the clipboard, ready to paste into a chat.

It also records the screen with sound, for the meetings you have to be in.

The site with the pictures and the download table:
[aa-blinov.github.io/puuush](https://aa-blinov.github.io/puuush/).

![The region picker](docs/ui-overlay.png)

[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![CI](https://github.com/aa-blinov/puuush/actions/workflows/ci.yml/badge.svg)](https://github.com/aa-blinov/puuush/actions/workflows/ci.yml)

---

## Quick start

Download the installer for your system from the
[latest release](https://github.com/aa-blinov/puuush/releases/latest):

| Platform | File | How to install |
| --- | --- | --- |
| Linux | `.AppImage` | `chmod +x puuush-*.AppImage` and run it, or take the `.deb` and install it with your package manager. |
| macOS | `.dmg` | Open it and drag the app into Applications. Two files: one for Apple silicon, one for Intel. |
| Windows | `.exe` | Run the installer. It asks where to put the app, and the default is fine. |

The builds are not signed with a Developer ID, so macOS asks before it
opens the app. The shortest way past it is to clear the quarantine flag off
the image before opening it:

```bash
xattr -dr com.apple.quarantine puuush-*.dmg
```

After that the image opens like any other. If the flag is already set,
drag `puuush.app` into Applications, open it with the right mouse button,
choose **Open**, and confirm once: later launches are a plain double click.
On Windows it is More info, then Run anyway.

The app lives in the tray and has no main window. The hotkey and the tray
menu are the whole interface.

To run it from the source instead:

```bash
npm ci
npm start
```

Node 22 and Electron 44. `npm start` builds the two windows first and then
runs the app. The windows are built from `renderer/` into `src/renderer/`,
and the built files stay out of git, so the installers are built from what
the build produced.

| Platform | Build | Artefact |
| --- | --- | --- |
| macOS | `npm run dist:mac` | `.dmg`, Apple silicon and Intel |
| Windows | `npm run dist:win` | NSIS installer, x64 |
| Linux | `npm run dist:linux` | AppImage and `.deb` |

## What it does

- **Screenshot a region.** The frame is cut from the original screen capture
  rather than from the picture on screen, so a Retina display keeps its full
  resolution in the uploaded file. The settings choose whether the shot becomes
  a link or goes straight to the clipboard as an image.
- **Put the link in the clipboard.** The upload is checked with a real
  request before the link is copied, so a clipboard entry always resolves.
- **Bring your own server.** With a server configured the file lands on your
  own domain. Without one it goes to a cloud host, and the interface says
  which one served the last link. Several cloud hosts are built in, and the
  speed test picks the quickest from where you are.
- **Or bring your own bucket.** S3 and MinIO are first-class targets: the
  access and secret keys stay on this machine (only the request signature
  travels), the file goes into a public bucket with its real content type,
  and the link opens as a picture in the browser. In the auto mode the bucket
  is tried after the own server and before any public host.
- **Refuse a file that is too large.** Anything over 64 MiB is rejected before
  it leaves the machine. A screen recording is allowed up to four gigabytes,
  and it is sent as a stream: the file never sits in memory in one piece.
- **Pick on any screen.** The picker opens on every display at once, so you
  drag the frame on the monitor you are looking at, and the crop is taken
  from that screen.
- **Record the meeting.** One key starts and stops the recording. It can take
  the screen under the pointer, a region selected before the start, a specific
  monitor, or every monitor in one frame. Video takes the microphone and, on
  Windows, the system sound, and mixes both into one WebM audio track. The
  settings also offer a silent GIF at 30 or 60 fps. GIF width is capped at 1600
  pixels for 30 fps and 960 for 60 so the encoder keeps up instead of turning
  the animation into a slideshow. Quitting during a recording stops it and
  saves the file before the app exits.
- **Mark it up before it goes.** After the region is picked, an editor opens:
  a pen, a highlighter, a line, an arrow, a rectangle, an ellipse, text,
  numbered steps, a mosaic over the secrets and a crop. Enter sends,
  Ctrl+C puts the picture in the clipboard, Esc discards the shot. It can be
  turned off in the settings, and then the shot goes straight to the upload.
- **See what is happening.** While a recording runs, a red frame marks the
  recorded screen and a panel at the bottom holds the timer, pause and stop;
  neither shows up in the video. The tray icon blinks red during recording and
  shows a busy state during upload.
- **Find a result later.** The gallery previews saved screenshots and lists
  recordings and uploaded files. Copy a file or link, open it, show it in its
  folder, or save a copy elsewhere.
- **Use native window controls.** Settings and the gallery use the native
  Electron titlebar and app icon. The app menu stays in the tray.
- **Choose where the result goes.** Screenshots can become a link or an image
  in the clipboard. Recordings can become a link, a file in the clipboard, or
  a file on the disk. A quiet microphone can be raised to 150 or 200 percent.

## Screenshots

| The region picker | The settings window with its Electron titlebar |
| :---: | :---: |
| ![The region picker](docs/ui-overlay.png) | ![The settings window](docs/ui-settings.png) |

The recording section of the settings window:

![The recording settings](docs/ui-recording.png)

Open **File gallery** from the tray or the History section in Settings to
preview recent captures and work with their files and links.

The settings window also has a broken-state screenshot, taken from a
configuration file that could not be read:

![The settings window with an unreadable configuration](docs/ui-settings-broken.png)

The interface speaks English by default, and Russian is one click away in the
settings; the choice covers the tray, the notifications and the command line
as well as the windows. The screenshots in this file are all English.

## How it works

```
hotkey -> screen capture -> region crop -> upload -> link -> clipboard
```

```
hotkey -> record (screen + microphone + system sound) -> upload -> link
```

The capture uses Electron's `desktopCapturer` and measures the bitmap that
actually arrived, so the crop is in device pixels rather than in the scaled
coordinates the pointer reports.

The upload tries the configured server first, then the configured S3/MinIO
bucket, and falls back to the cloud hosts: x0.at, uguu,
pomf2, catbox, then litterbox. In the settings there is a speed test that uploads a
small file to each cloud host from this computer and puts the working ones in
the measured order — latency differs a lot between regions, and the fastest
host in one country is often slow in another. The S3 link is built from the
public address of the bucket: an empty field means the endpoint itself, which
is how a local MinIO serves its public buckets.

A file over 8 MiB is uploaded as a stream rather than being built in memory,
and the own server writes such a file straight to the disk. The recording of a
meeting is hundreds of megabytes, and holding it in RAM twice would be a
problem on any ordinary machine.

While the app is open it also serves uploaded files from a short local link;
that link works without the remote host and lives until the app quits. Every
upload candidate is tried with the same file, and the first one that answers
with a working link wins.

The link identifier is 96 bits of entropy, so a link cannot be guessed. The
client marks its own uploads with a random prefix, which is how the server
tells its own files from a file somebody else posted.

## Configuration

The settings window holds the three hotkeys (link, picture alone, and screen
recording), the upload target, and the behaviour
around the tray (including start at login on macOS and Windows). The window is a separate window, and it closes to the tray
by default.

The server reads a JSON file, `/srv/puuush-server/config.json` by default,
or whatever `PUUUSH_CONFIG` points at:

| Key | Default | What it does |
| --- | --- | --- |
| `host` | `127.0.0.1` | The address it listens on. |
| `port` | `8099` | The port it listens on. |
| `dir` | `/srv/media` | Where the files are written. |
| `write_key` | none | The key the client sends in the `Authorization` header. |
| `public_base` | none | The public prefix of the links it hands out. |
| `max_bytes` | `33554432` | The largest single file, in bytes. |
| `max_total_bytes` | `2147483648` | The largest total, in bytes. |
| `keep_days` | `30` | How long a file is kept. |
| `max_files` | `5000` | How many files are kept. |

`server/config.example.json` holds the same file with the values filled in.

The server has no dependencies. It uses `node:http` and nothing else, and it
is updated by copying one file and restarting the systemd unit. Caddy serves
the files themselves, because it already serves everything else on that
machine, and a second server in the hot path would only make it slower.

## Development

```bash
npm ci                # install
npm start             # build the windows, then run the app
npm run cli           # run the app from the command line
npm test              # run the tests
npm run check         # build, lint, svelte-check, tests, syntax check
npm run test:electron # the checks that need a real Electron window
npm run shots         # re-take the screenshots in this file (English only)
npm run dist          # build for all three platforms
npm run release:notes 1.1.0   # the release notes of a version
```

`npm test` runs the Node test runner over `test/puuush.test.js`,
`test/regressions.test.js` and `test/editor.test.js`. `npm run check` builds
the windows, runs ESLint and `svelte-check` over the components, adds
`node --check` on every source file of the main process and of the server,
and that is what CI runs.

`npm run test:electron` opens the real windows: the region picker has to
confirm a frame, cancel with Esc, and must not publish the whole screen for a
thin drag; the settings window has to write what the person chose to disk;
the editor has to open after a region is picked and to upload what it
produced; the recording has to produce a real WebM with a sound track, and
that file has to reach the server and come back by its own link.

The interface is built on the [monos-ui](https://github.com/aa-blinov/monos-ui)
kit: Svelte 4, a Tailwind preset and a layer of tokens. The kit is not on npm
yet, so it is installed straight from its repository, and `npm ci` fetches it
from there.

### Releases

A tag of `v*` builds the installers for all three platforms on their own
runners and publishes them on the
[releases page](https://github.com/aa-blinov/puuush/releases). The version in
the tag has to match the version in `package.json`, and the release body is the
matching section of `CHANGELOG.md`, so the notes and the build cannot drift
apart. The workflow is `.github/workflows/release.yml`.

The words of the interface live in `src/locales/en.json` and
`src/locales/ru.json`, one dictionary for the whole application: the tray,
the notifications, the command line and the two windows read the same file.
English is the default, Russian is picked in the settings, and the choice is
kept in `settings.json` next to everything else. A word that is not in the
dictionary shows up as its key, so a missing translation is visible at once
instead of quietly disappearing.

| Path | What it holds |
| --- | --- |
| `src/main.js` | The tray, the hotkey, the region picker, the settings window. |
| `src/cli.js`, `src/selftest.js`, `src/hotkey.js` | The command line mode, `--selftest`, hotkey parsing. |
| `src/capture.js` | The screen capture and the crop. |
| `src/recorder.js` | The recording session: streams, WebM/GIF on the disk, pause and stop. |
| `src/editor.js` | The screenshot editor window. |
| `src/upload.js` | The upload targets and the fallback order. |
| `src/s3.js` | The S3/MinIO target, signed with SigV4 on this machine. |
| `src/store.js` | The settings file. |
| `src/i18n.js`, `src/locales/` | The language of the main process and the two dictionaries. |
| `src/local-server.js` | The local share: the file is already on the disk, and this serves it while the app is open. |
| `renderer/` | The sources of the windows: Svelte, Tailwind, the kit. |
| `src/renderer/` | The built windows. Not in git, built by `npm run build:renderer`. |
| `server/index.js` | The upload receiver. |
| `site/` | The published site. Plain HTML and CSS, served by GitHub Pages as it is. |
| `test/electron/` | The checks that need a real Electron window. |
| `assets/` | The icons and the tray images. |

The client sends its key in the `Authorization` header rather than in the
URL, because the URL ends up in the access log of every proxy in front of the
server, in plain text.

## License

MIT, © Alexander Blinov. See [LICENSE](LICENSE).

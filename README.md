# NC Viewer

A browser-based G-code / NC viewer and verifier for mills and routers (3–5 axis), lathes,
lasers / plasma cutters and 3D printers. Paste or open a program, enter your stock size, and it
checks the code and shows it running in 3D with real tool models.

Everything runs in the browser (plain HTML/JS + vendored three.js). No build step, no external
services.

## Features

- **Paste, open, or drop** G-code (`.nc`, `.ngc`, `.gcode`, `.tap`, `.cnc`, `.mpf`, …) or load one of
  11 demos. The editor is highlighted and re-checks as you type.
- **Any machine**: mills and routers (3-axis plus 4th/5th-axis rotary), **lathes**, **lasers / plasma**
  and **3D printers**. The machine is auto-detected, or pick it in the Stock tab.
- **Stock / material size** per machine: block or round bar (mill), bar diameter, length and bore
  (lathe, drawn in a chuck), sheet (laser), bed and build height (printer); where program zero is;
  material. **Fit stock to toolpath** sizes it for you; a `(STOCK 100 X 80 X 12)` comment is read
  when you open a file.
- **3D view**: Iso/Top/Front/Right/Back/Left, perspective/orthographic, color by move type, tool or
  depth, live **material removal** (height map on mills and lasers, revolved profile on lathes),
  chips/sparks, camera follow, click a toolpath line to jump to its code.
- **Tools** with 3D models: end mills (flat, ball, bull), face mills, drills, spot drills, chamfer
  mills, V-bits, taps, thread mills, reamers, boring bars, lathe turning/grooving/threading
  inserts (ISO codes like `CNMG 120408` are read), printer nozzle, laser head, plasma torch.
  Read from program comments and editable in the Tools tab.
- **Playback** 1×–1000×, step by line, scrub; the running line is highlighted in the editor.
- **Simple layout**: Open, Paste and Examples up top; less-used actions (save, new, convert air
  moves) in the ⋯ menu; settings grouped into folding sections; a 3-step quick start on first visit.
- **Run time** from the program feeds plus rapid XY/Z rates, acceleration and tool-change time
  (Settings).
- **Convert air moves to G0** (⋯ menu, with Undo) shows the time saved.
- **Made for learning**: every button, field, stat and verification message has a plain-language
  tooltip (hover, keyboard focus, or press-and-hold on touch screens). Hover any G/M code, letter,
  variable or macro keyword in the editor to see what it means on the current machine; press **F1**
  to open it in the reference.
- **G-code reference page** (`reference.html`): how a line works, ~100 G codes, ~35 M codes, every
  address letter, macros and variables, and a glossary — searchable, filtered by machine.

## Production details

- **Never freezes**: every program is analysed in a background Web Worker; if workers aren't
  available it falls back to the page. Endless macro loops stop after a few seconds (or 1.5 million
  moves) with a clear error, and crash checks on huge programs are time-limited.
- **Robust parsing**: a fuzz test feeds thousands of random and mangled programs through every
  machine type on each test run; none may crash or produce invalid coordinates.
- **Works offline** after the first visit (service worker, network-first so updates show at once)
  and can be installed as an app (web manifest).
- **Safe deploys**: `server.py` sends ETags and makes browsers revalidate app files, so a new
  version is never mixed with old cached modules; three.js is cached for a week.
- **Saves your work** in the browser (program, stock, settings, tool edits); Ctrl+S downloads it.
- **Works without 3D graphics**: if the browser has no WebGL (hardware acceleration off, blocked
  GPU), the 3D panel says so and everything else (opening and pasting programs, examples, checks,
  stock, tools, info, settings and the G-code reference) keeps working.
- **CI**: GitHub Actions runs the tests (including the app in headless Chromium with and without
  WebGL) and a server smoke test on every push.

## Loading only what's needed

- Demo programs, lathe/laser/printer tool models, the thick highlight-line add-on and the
  reference data are separate files loaded the first time they're used.
- Programs over ~150 KB are analysed in a background Web Worker (`worker.js`), so the page stays
  responsive; smaller ones are analysed instantly on the page. Both use the same `pipeline.js`.
- The interpreter only parses lines that actually run, and the editor only draws the visible lines.

## G-code the interpreter runs

| Area | Supported |
| --- | --- |
| Motion | G0 G1 G2 G3 (IJK or R, helical, multi-turn P), G5/G5.1 splines, G12/G13 circle pockets, G33 threading, G38.x probing, G17/G18/G19 planes |
| Cycles (mill) | G73 G74 G76 G81–G89 with G98/G99, L/K repeats, G91 incremental |
| Cycles (lathe) | G70 G71 G72 G73 (P/Q profiles), G74 G75 peck/groove, G76 threading (Fanuc two-block and LinuxCNC), G90 G92 G94, G32; X in diameter, U/W incremental, G96/G97 constant surface speed with G50 limit |
| Coordinates | G20/G21, G90/G91, G90.1/G91.1, G54–G59 and G54.1 with G10 L2/L20 offsets, G52, G92, G53, G28/G30 to a set home, G16 polar, G68 rotation, G51 scaling, G51.1 mirror, G7/G8 |
| Compensation | G41/G42 cutter compensation (offset path, gouge warning), G41.1/G42.1, G43/G44/G49, G43.4/G234 TCP |
| Rotary | A/B/C axes, drawn in the part frame (rotary table centred on program zero) |
| Macros | Fanuc/Haas macro B: `#` variables, expressions and functions, IF…GOTO, IF…THEN, WHILE…DO/END, GOTO, G65 with arguments, `#3000` alarms, position and offset system variables; LinuxCNC o-words: sub/call/return, if/elseif/else, while, do-while, repeat, break/continue, named `#<params>` |
| Subprograms | M98 P L, M97 (Haas), M99, nested 16 deep |
| 3D printers | E absolute/relative (M82/M83), G92 E, retractions (also G10/G11), temperatures (M104/M109/M140/M190), layers, filament use |
| Lasers / plasma | M3/M4/M5 with S power, beam-off travel, through-cut simulation |

## What "verify" checks

| Kind | Checks |
| --- | --- |
| Syntax | unknown/malformed words, unclosed comments, duplicate words, G codes from the same modal group on one line, bad expressions, missing GOTO labels / END / endif |
| Program | units set before moving, end code, code after the end, M6 without T, G43 H mismatch, missing G43 after a tool change, missing subprograms, endless loops, macro alarms |
| Motion | feed moves without F, arcs without I/J/K or R, arc end point off the circle, unreachable R arcs, cycle R/Z/Q problems, cutter-compensation gouges |
| Mill crash checks | **rapids through material**, cutting with the spindle off, drills/taps moving sideways, cutting deeper than the flute length, **holder hitting the stock**, cutting below the stock, tap feed ≠ pitch × rpm |
| Lathe | rapids into the part, cutting with the spindle off, crossing the centre line, G96 without a spindle limit |
| Laser / printer | cuts off the sheet, beam never on; moves outside the build volume, extruding below the bed, extruding before the hotend is heated, first-layer height |
| Machine | spindle speed and feed above your limits |

Not simulated: tool-nose radius compensation on lathes, lathe live tooling (C axis), G68.2 tilted
planes, G66 modal macros, subprograms in other files. Rotary jobs are drawn, but material removal is
off for them.

## Hosting with WebManager

Two ways, both from this repository:

- **Static site (simplest)** — in WebManager **Sources**, connect this repo and tick the
  `static` folder (it has `index.html`). No server process needed.
- **App** — the repo root has a `Dockerfile` and `webmanager.json` (health check
  `/api/health`, 64 MB), so **Deploy as an app** works too. `server.py` is a tiny
  standard-library server for `static/`.

## Setup

Pick one. The app itself is just the files in `static/`; the server only serves them and adds a
health check, caching and security headers.

### Docker

```bash
git clone https://github.com/coolguy1333/NC-Viewer.git
cd NC-Viewer
docker build -t nc-viewer .
docker run -d --name nc-viewer -p 8080:8080 --restart unless-stopped nc-viewer
# open http://localhost:8080   (health check: http://localhost:8080/api/health)
```

To use another port inside the container, pass it and publish the same one:
`docker run -d -p 9000:9000 -e PORT=9000 nc-viewer`.

### Python (no Docker)

Needs Python 3 and nothing else (standard library only; CI and the Docker image use 3.12).

```bash
git clone https://github.com/coolguy1333/NC-Viewer.git
cd NC-Viewer
python3 server.py                  # http://localhost:8080
PORT=9000 python3 server.py        # another port
```

Stop it with Ctrl+C (it also exits cleanly on SIGTERM).

### Node (tests)

Node 18 or newer. There are no dependencies to install.

```bash
npm test                           # interpreter, verifier, fuzz, server and browser tests
```

The server tests start `server.py`, so they need `python3` too (they are skipped without it).
The browser tests also need Playwright and Chromium; they are skipped when Playwright isn't
installed. To run them:

```bash
npm install --no-save playwright@1.63.0
npx playwright install chromium
npm test
```

To run the app, use Docker or Python above (the `/api/health` check, the version shown in
Settings and the security headers come from `server.py`), or a static host below.

### Any static web host

Upload the `static/` folder (it has `index.html`), or point WebManager at it as described above.
No build step.

## Settings

### Server (environment variables, all optional)

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8080` | Port to listen on (0–65535). |
| `REQUEST_TIMEOUT` | `15` | Seconds a client may take for each read or write before the connection is dropped (at least 1). |

An invalid value stops the server at startup with a message saying which setting is wrong.

### In the app

These are saved in each browser (local storage). **Settings → Machine speeds & limits → Reset to
defaults** puts the machine values back.

| Setting | Default |
| --- | --- |
| Machine | Auto-detect |
| Units for machine settings | mm |
| Rapid XY / Rapid Z | 5000 / 2000 per minute |
| Accel XY / Accel Z | 250 / 100 per s² |
| Tool change | 5 s |
| Max spindle | 24000 rpm (0 = no check) |
| Max feed | 10000 per minute (0 = no check) |
| If no G20/G21 | mm |
| G28 home X / Y / Z | 0 / 0 / 50 |
| Stock (mill) | Block 100 × 80 × 12 mm, X0 Y0 front-left corner, Z0 top, aluminum |
| Stock (lathe) | Bar Ø50 × 100 mm, solid, Z0 at the face, steel |
| Stock (laser) | Sheet 400 × 300 × 3 mm, X0 Y0 front-left, Z0 top, wood |
| Stock (3D printer) | Bed 220 × 220, 250 mm tall, X0 Y0 front-left, Z0 bed surface |
| Color toolpath by | Move type |
| Show stock / material being cut / tool | on / on / on |
| Show tool holder | off |
| Show rapid & travel / cutting moves | on / on |
| Grid / X Y Z arrows / chips & sparks | on / on / on |
| Editor follows the running line | on |
| Camera follows the tool | off |
| Simulation detail | Medium |
| Playback speed | 25× |

## Releases

Versions are `vMAJOR.MINOR.PATCH` and are made automatically by
[release-please](https://github.com/googleapis/release-please):

- Start every commit message and PR title with `fix:` (bug fix → patch), `feat:` (new feature →
  minor) or `feat!:` (breaking change → major). `docs:`, `chore:`, `refactor:`, `test:`, `ci:`,
  `perf:` and `build:` are fine too but don't make a release on their own. A check on every PR
  enforces this.
- Merge PRs with a **merge commit** (not squash), so every commit message reaches `main`.
- release-please keeps one open "release" PR with the next version and changelog. Merge it when
  you want to ship: it bumps `package.json`, tags `vX.Y.Z` and publishes the GitHub release.

The version shown in the app (Settings) and by `/api/health` comes from `package.json`.

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — free for noncommercial use; commercial use needs
written permission (see `LICENSE`).

## Layout

```
server.py            stdlib static server + /api/health (for app hosting)
Dockerfile           WebManager app image
webmanager.json      WebManager app settings
static/              the whole app (deployable as a static site)
  index.html         the viewer
  sw.js, manifest.webmanifest   offline support / install as an app
  reference.html     the G-code reference page
  css/style.css, css/reference.css
  js/expr.js         line lexer + macro expression parser
  js/gcode.js        G-code interpreter (all machines, macros, cycles, compensation)
  js/analyze.js      timing, stats, verification
  js/pipeline.js     parse → tools → timing → checks (shared by page and worker)
  js/worker.js       background analysis for big programs
  js/refdata.js      reference data (G/M codes, letters, macros, glossary)
  js/reference.js    reference page
  js/tips.js         tooltips and plain-language explanations
  js/sim.js          material removal (height map; lathe profile)
  js/tools.js        tool types, comment parsing, cutting profiles
  js/toolmesh.js     3D tool models (mill); toolmesh-extra.js: lathe / printer / laser
  js/viewer.js       three.js scene
  js/editor.js       highlighted code editor
  js/main.js         UI wiring
  js/demos.js        demo programs
  vendor/three/      three.js r170 (MIT)
tests/               node --test (unit, demo, fuzz, server and browser tests)
.github/workflows/   CI, PR title / commit checks, release-please
```

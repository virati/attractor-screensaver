# Strange Attractor Screensaver

A hundred and twenty-nine chaotic systems, integrated and drawn entirely on the
GPU, cycling one after another as a screensaver. Forty-three are a direct port of
Ricky Reusser's
[*Strange Attractors on the GPU, Part 2*](https://observablehq.com/@rreusser/strange-attractors-on-the-gpu-part-2)
— same systems, same parameters, same Runge–Kutta-on-a-texture trick — rebuilt as
a dependency-free WebGL2 page with a director that keeps it interesting for hours.
The other eighty-six come from William Gilpin's
[dysts](https://github.com/williamgilpin/dysts) catalogue: 3D and 4D flows,
forced oscillators, and 2D maps (see [Systems from dysts](#systems-from-dysts)).

Each system holds the screen for five minutes, with a panel in the top right
that says where it came from and what it was built to describe, creeping upward
at reading pace.

![Halvorsen](preview/halvorsen.jpg)
![Lorenz](preview/lorenz.jpg)

## Run it

```sh
bin/attractors              # interactive window
bin/attractors --idle       # screensaver mode: no cursor, any input dismisses it
bin/attractors --continuous # parameters drift while each system plays
bin/attractors --bright     # designed backgrounds instead of OLED true black
bin/attractors --all-displays   # one instance per monitor
```

The launcher starts a throwaway static server on localhost and opens a kiosk
browser window at it. It finds Chromium, Chrome, Brave, Edge or Firefox, native
or Flatpak; set `ATTRACTORS_BROWSER` to override.

You can also build a single self-contained file and open it anywhere:

```sh
node tools/build-single.mjs     # -> dist/attractors.html
```

## Install as the actual screensaver

```sh
./install.sh 600 3600       # screensaver at 10 min, displays off at 1 hour
```

The first number is when the screensaver starts, the second when Plasma turns
the panels off. The installer also stops the screensaver 30 seconds before that,
so a GPU-saturating page is not left rendering into a switched-off OLED all
night, disables dimming on AC (it was landing on top of the screensaver) and
sets the lock screen to match the display-off time. Only the AC profile is
touched.

## More than one display

`--all-displays` runs one instance per monitor. Each gets its own share of the
systems — the list is sliced on its canonical order before being shuffled, so
two displays are never showing the same attractor at the same time.

A Wayland client cannot choose which monitor it opens on, so the compositor has
to be told. The launcher writes a KWin script from the display layout and loads
it over D-Bus for the life of the session. It matches each window by title and
moves it to one output, then fullscreens it. Because the script is written at
start-up there is nothing to re-run when monitors change.

Four things there cost a long time, and all four look obvious afterwards.

**KWin will not load a script from `/tmp`.** `loadScript` returns an id and
`isScriptLoaded` answers true, and the script never runs. It has to live under
the data directory. This is why an earlier version appeared to prove that KWin
scripting did not work at all.

**KWin runs on the host**, where this home is `/var/home`, so the path handed to
it has to be the real one rather than the `/home` symlink.

**A tiling script will undo the placement.** krohnkite re-tiles windows as they
appear and dragged the screensaver straight back into a tile, which looked
exactly like the placement never happening. `install.sh` adds `Attractors` to
its `ignoreTitle`. Another tiler would need the same by hand.

**Window rules cannot do this job.** Matching on class fails because Chromium
derives an app window's Wayland app_id from the URL, which carries a port that
changes every run, and `--class` does not affect it. Matching on title fails
because a rule is evaluated when the window maps and the title is set by the
page after it loads. The script works precisely because it can wait for
`captionChanged`.

The move and the fullscreen are also separate steps: fullscreening a window
that has not landed on its output yet just fullscreens it where it already was,
which put both windows on one screen.

This writes two systemd user units. `attractor-idle.service` runs `swayidle`,
which listens on `ext-idle-notify-v1` (KWin 6 speaks it, as do the wlroots
compositors) and starts `attractor-screensaver.service` when the session goes
quiet. Touching anything makes the page call `/__quit`, which tears the server
and the browser window down together; `swayidle`'s resume hook stops the unit as
a backstop.

```sh
systemctl --user start attractor-screensaver.service   # try it now
journalctl --user -u attractor-idle -u attractor-screensaver -f
```

Run `install.sh` on the host, not inside a toolbox or container.

## Lie brackets of dysts systems

Pick any two of the 3-D flows in [dysts](https://github.com/williamgilpin/dysts)
and watch their Lie bracket

    [f, g](x) = (∂f/∂x) g(x) − (∂g/∂x) f(x)

as a system of its own:

```sh
bin/attractors --bracket Rossler SprottA    # build it if needed, hold it on screen
bin/attractors --lie                        # cycle every bracket built so far
```

The bracket is computed with [autoLie](https://github.com/virati/autoLie)
(a submodule; see `third_party/`). `tools/lie_pairs.py` traces both
right-hand sides to sympy, forms the bracket in closed form, prints it as GLSL
and refuses it unless it agrees with autoLie's autograd bracket on the
attractor. Then it runs the field through the same RK4 the shader uses, to pick
a time step, a seed and a view, and compiles the shader with
`glslangValidator`.

```sh
python tools/lie_pairs.py list                # the 81 dysts flows that trace cleanly
python tools/lie_pairs.py add Hadley Tsucs2   # build and keep one
python tools/lie_pairs.py search --count 10   # keep random pairs that come out chaotic
python tools/lie_pairs.py remove Hadley Tsucs2
```

Most brackets do not have an attractor. 48 of the 81 systems have constant
divergence, and since div [f, g] = g·∇(div f) − f·∇(div g), any two of those
bracket to a volume-preserving field, which cannot attract anything. Most of
the rest bracket to cubic fields that run off to infinity. Of 120 pairs drawn
from the other 33, 16 had a bounded bracket. An unbounded one is kept anyway
when you ask for it by name: [g, f] (the same curves run backwards) is tried
first, and failing that, particles are re-seeded near f's attractor whenever
they stray, so you see the bracket's flow where it matters. The history panel
says which you are looking at.

Setup, once:

```sh
git submodule update --init
uv venv .venv && uv pip install --python .venv/bin/python -r tools/requirements-lie.txt
```

## Controls

Interactive mode only — in `--idle` mode any input dismisses the screensaver,
except <kbd>C</kbd>, which flags the system and leaves it running.

| | |
|---|---|
| <kbd>←</kbd> <kbd>→</kbd> | previous / next attractor |
| <kbd>↑</kbd> <kbd>↓</kbd> | more / fewer particles, ×1.19 per press; the change fizzles in/out without restarting |
| <kbd>R</kbd> | reroll the palette, camera and line style |
| <kbd>space</kbd> | hold on this one |
| <kbd>H</kbd> | hide the overlay |
| <kbd>I</kbd> | hide the history panel on its own |
| <kbd>C</kbd> | flag this system for later analysis (works in `--idle` too) |
| <kbd>J</kbd> | show / hide the Jacobian support grid |
| <kbd>F</kbd> | fullscreen |
| <kbd>?</kbd> | show / hide the key list (shown for 10 s at start) |
| drag / scroll | orbit / zoom |
| scroll over the panel | read at your own pace; auto-scroll resumes after 12s |

## Flagging systems

Press <kbd>C</kbd> on anything worth a closer look. A line goes to
`~/.local/share/attractors/flagged.jsonl` (`ATTRACTORS_FLAGS` overrides) with
the field as GLSL, the parameters at that moment (drifted ones included) and the
published ones, the Jacobian support, `dt`, the seed box and view, and for a Lie
bracket the two dysts systems. A toast at the top says where it went.

```sh
bin/attractors --flagged          # one line per system, with its Jacobian support
python3 tools/flagged.py --json   # latest record per system
```

or `pandas.read_json(path, lines=True)`. The flag file is written by the
launcher's server; `dist/attractors.html` opened as a bare file has none, so
there the record goes to the browser's localStorage and the toast says so.

## Jacobian support

`--jacobian` (or <kbd>J</kbd>) shows a frosted 3×3 grid, rows ẋ ẏ ż and columns
x y z: red where ∂fᵢ/∂xⱼ is nonzero, clear where it is zero. An entry is live
when its variable appears in the component and its partial, by central
differences at 64 trajectories of the trail buffer and the current parameters,
is nonzero somewhere on the attractor — so a term with a zero coefficient reads
as absent. A 2D map leaves the ż row empty; a 4D system shows its first three
coordinates, with w held at each sample's value. In `--continuous` mode it is
rechecked every two seconds.

## Options

Passed as query parameters, or as bare arguments to `bin/attractors`:

```sh
bin/attractors --idle duration=30 theme=dark particles=2048
```

| | default | |
|---|---|---|
| `duration` | `300` | seconds per attractor; `0` holds the first one forever |
| `fade` | `1.4` | seconds of cross-fade between attractors |
| `theme` | `any` | `dark`, `paper`, or `any` |
| `oled` | `1` | `0` restores the designed backgrounds and the light palettes |
| `attractor` | — | pin the opening system, e.g. `attractor=Lorenz` |
| `set` | `classic` | the 129 systems (Reusser's 43 and dysts's 86); `lie` cycles the Lie brackets (below), `all` both |
| `look` | — | `notebook`: Reusser's rendering — white paper, flat fat strokes, framed from inside |
| `palette` | random | pin one by name, e.g. `palette=Notebook` (see `src/palettes.js`) |
| `zoom` | `1` | frame tighter (>1) or looser (<1) than the director would |
| `msaa` | GPU max | multisample count for the offscreen target; caps it |
| `bloom` | `0.55` | glow strength on dark palettes; `0` for none |
| `bloomThreshold` | `0.3` | brightness where the glow starts |
| `post` | `1` | `0` draws straight to the canvas: browser MSAA, no bloom |
| `particles` | `384` | trajectories simulated in parallel |
| `steps` | `50` | samples per trail, i.e. how long the comet tails are (2–512) |
| `speed` | `1` | integration steps per display frame |
| `dpr` | `2` | device-pixel-ratio ceiling |
| `hud` | `1` | `0` hides the name and equations |
| `history` | `1` | `0` hides the history panel |
| `jacobian` | `0` | `1` shows the Jacobian support grid (`--jacobian`) |
| `dots` | `0` | `1` draws each sample as a dot instead of a trail (`--dots`): the joint discs of the old renderer without the segments, which is how the dysts branch drew maps |
| `continuous` | — | drift the parameters instead of holding them fixed |
| `sweep` | `0.12` | drift amplitude, as a fraction of each published value |
| `sweepPeriod` | `55` | seconds for the base drift cycle |
| `seed` | — | repeat a run exactly: same palette, camera and playlist |
| `blend` | — | `1` blends the soft edge instead of alpha-to-coverage; see below |
| `colorBy` | random 0 or 1 | `0` colours by the particle's seed radius, `1` by its index |
| `width` | random 4–11 | stroke thickness, in pixels |
| `taper` | random 0.1–0.6 | how sharply the stroke narrows toward the tail |
| `tailFade` | random 0.08–0.42 | how quickly the tail fades out |
| `smooth` | `4` | curve pieces per integration step (1–16); `1` draws straight chords |

## OLED power

Backgrounds are driven to true black by default, because this is meant to run
unattended on an OLED panel and a pixel at zero draws no current at all. Two
things change from the palettes as designed:

- every dark ground drops from its near-black (`#07090e`, `#0b0605`, …) to
  `#000000`, and the grid room — the largest lit area after the trails — is
  dimmed from 0.32 to 0.18;
- the three light palettes are dropped from the default pool. A light scheme
  cannot be made frugal, only avoided: its ink is dark, so a black ground would
  leave nothing visible.

Measured over a headless 1600×900 render of the same system:

| | mean panel luminance | pixels drawing nothing |
|---|---|---|
| default | **7.8%** | 55% |
| `--bright`, dark palette | 8.3% | 0% |
| `--bright`, light palette | 92.1% | 0% |

The near-blacks were never the main cost — dropping them to zero moves mean
luminance by about half a point, though it does take 55% of the panel to fully
off, which is worth more than that half point suggests since an OLED subpixel
at zero is switched off rather than driven dim. The real saving is the light
palettes: three of the fifteen, so one shot in five used to be a near-white
screen. Averaged over a session that is roughly 25% mean luminance before
against 7.8% after.

`--bright` (or `oled=0`) restores the original behaviour. An explicit
`theme=paper` is still honoured either way — asking for a light ground outright
is taken to mean you want one.

## Edges and colour, against the notebook

The notebook these came from looks smoother, and it is worth writing down what
was tried about that, because most of it did not work.

**The colour scheme is not the difference.** The notebook offers the same two
choices as this does and defaults to the same one — its `colorBy` prop is a
`vec4` but only ever gets `[0,0,1,0]` or `[0,0,0,1]`, colouring by the
particle's seed radius or by its index. `colorBy` here now takes any value
between the two, which the notebook cannot do, but that is a new knob rather
than a repair.

**The edges are the difference, and it cannot be had cheaply.** This resolves
the soft edge of its stroke with alpha-to-coverage, which turns the alpha into a
multisample coverage mask. That keeps the pass opaque, so trails depth-test
against each other with no sorting at all — but coverage has only about as many
levels as the buffer has samples, applied through a fixed dither, so every cap
and joint edge is quantised and stair-steps.

`blend=1` swaps that for real alpha blending, which resolves the edge at full
precision. It looks worse. The joints are separate discs drawn underneath the
segments, and they stay invisible only while the segments are painted over them
opaquely; blended, every disc shows through and the trails read as chains of
beads. Moving the tail fade into alpha, which is what the notebook does, makes
it worse again for the same reason. Both were tried and backed out. Doing this
properly needs a depth pre-pass so only the nearest fragment blends, which is a
second pass over every segment.

**Banding.** The tail fade mixes toward the background, and against a true-black
ground the dark end of that ramp has few 8-bit values left to walk. There is now
a sub-step ordered dither on the output, which is correct and free — it raises
the distinct-colour count of a frame by about 4% — but on a dense attractor
there is no large smooth gradient for it to fix, and at 5x zoom it is not
visible. It will matter on a sparse, long-tailed setting.

## The trail

Between two samples the trail is a curve, not a straight line: a centripetal
Catmull-Rom spline through the two samples and their neighbours, evaluated in
the vertex shader and cut into `smooth` pieces. Where the flow is fast the
samples are far apart, and drawn as chords the outer loops came out as
polygons. Centripetal knots (spacing by the square root of chord length) are
the variant that cannot overshoot into a loop or cusp the trajectory never
made. Ends of a trail and re-seed jumps get a reflected phantom neighbour, so
the curve just carries the chord on there. It costs nothing in the simulation;
the draw has `smooth` times as many instances.

`steps` is the trail length: how many past positions of each particle are drawn
behind it. Each trail is one trajectory, so cutting `steps` and raising
`particles` trades comet tails for a swarm of separate moving things.

```sh
bin/attractors steps=5 particles=1400 width=3 taper=0.1 tailFade=0.95
```

The last three are normally rerolled every shot, along with the palette and the
camera move. Giving one pins it; the others keep varying, and the random draw is
still made either way so pinning one does not change the values the rest get.

`steps` is now honoured at every rung of the quality ladder. The ladder sheds
work when frames run long by dropping trajectories, not by shortening trails —
its rungs used to carry step counts of their own (90, 120, 150), which meant a
request for short tails was silently overruled the first time a frame ran long,
and stayed overruled, since a rung once lost is never climbed back to.

## The history panel

The panel in the top right carries two or three paragraphs on the system
currently on screen: who derived it, what problem it came out of, and what is
worth knowing about how it behaves. It holds at the top for a few seconds,
walks up at about one line every two seconds, rests at the end and starts
again — roughly three passes in a five-minute stint. It scrolls itself because
in `--idle` mode there is nobody to scroll it: touching the mouse dismisses the
whole window.

The text lives in [`src/history.js`](src/history.js), keyed by attractor name,
alongside the sources it was written from. Nine entries carry a `caveat` line,
shown in italics at the end: these are systems that circulate through
visualisation tools under names the primary literature does not clearly
confirm, and the panel says so rather than inventing a citation. Two of them —
`Lorenz Mod 1` and `Lorenz Mod 2` — have no traceable source paper at all, and
their notes are drawn from reading the equations.

While the notes were being written it turned out that `Four-wing` and
`Wang-Sun` are the same system: identical equations, identical parameters,
entered twice under different names. Both entries say so.

## Systems from dysts

[`src/dysts.js`](src/dysts.js) is generated from the dysts package by
[`tools/gen-dysts.py`](tools/gen-dysts.py), and the playlist is Reusser's 43
followed by these, shuffled together.

```sh
uv venv .venv && uv pip install --python .venv/bin/python dysts sympy
.venv/bin/python tools/gen-dysts.py     # -> src/dysts.js
node tools/check-dysts.mjs              # GLSL, run as JS, against sympy
node tools/build-single.mjs
```

**Equations.** dysts writes each system as a Python right-hand side. The
generator calls it with sympy symbols in place of numbers, with `np` swapped for
a shim that answers in sympy, which gives the equations back as expressions. It
checks those against dysts's own `rhs` at random points, prints them as GLSL —
integer powers written out as products, since GLSL's `pow()` is undefined for a
negative base — and `check-dysts.mjs` then evaluates the printed GLSL as
JavaScript at recorded points to catch printer mistakes without a GPU.

**Pacing.** Reusser chose each step size by eye. Measured against dysts's
characteristic period for the 23 systems both sets carry, his steps come to a
median of about 300 frames per period, so every dysts flow is paced at that. A
float32 RK4 written to mirror the shader, seeded exactly as the shader seeds,
then splits each frame into as many substeps as it takes for the settled shape
to stop changing, and the settled cloud sets the view.

**Kinds of system.**

- *Flows in three or four dimensions.* The state texel has four channels, so a
  4D (hyperchaotic) system fits as it is; the picture is its first three
  coordinates.
- *Forced oscillators* (Van der Pol, FitzHugh–Nagumo, Brusselator, stick-slip,
  the fluid trampoline). These are 2D systems driven by a clock, carried as a
  third coordinate that grows without bound. The shader keeps it to [0, 2π),
  which is safe because the equations only see it through sines and cosines,
  and the renderer draws it as the angle round a torus, so the wrap never
  shows. Starting phases are spread round the clock so the ring fills at once.
- *2D maps* (Hénon, Ikeda, De Jong, Tinkerbell, Chirikov's standard map and
  others). Maps are drawn with the same trails as every other system, lying
  flat on the floor under a camera that looks down and turns them like a
  record. The standard map is periodic in both coordinates and is drawn on its
  torus, every coordinate taken mod 2π.

**What is left out.** 66 of dysts's 152 systems, each with its reason in the
header of `src/dysts.js`: the 31 that Reusser's set already carries (his tuned
versions are kept), 1D maps, delay equations, flows of five dimensions or more,
systems whose unbounded coordinates are angles rather than a single forcing
clock (the ABC flow, the double pendulum, the swinging Atwood machine), a
handful whose right-hand sides are not plain arithmetic, and the few that do
not survive the float32 mirror — the baker's map collapses to zero; Sprott L,
Q, the Sprott jerk system, Turchin–Hanski and the Bogdanov map shed stragglers
far outside the attractor; and Gumowski–Mira and the gingerbreadman fall onto
periodic orbits from the shader's seeds.

The history panel shows dysts's one-line description and citation for these;
the longer notes exist only for Reusser's systems.

## Continuous mode

`--continuous` stops treating the published parameter values as fixed and lets
them wander. Each parameter rides the sum of two slow sinusoids centred on its
published value, with incommensurate periods chosen so the combination never
repeats, so the shape is always changing and never jumps.

The motion is deliberately confined to about 12% either side of the published
values. Those values are the ones known to put each system on its attractor;
ranging further would mostly find the parameter regions where the attractor
collapses to a fixed point or escapes to infinity. Both sinusoids start at zero
phase, so the drift begins exactly where the spin-up left off.

Because the attractor changes size as well as shape, the camera re-frames every
four seconds from a 128-trajectory sample of the trail buffer, slewed in rather
than snapped. The parameter line under the title becomes a live readout,
rewritten four times a second.
| `idle` | off | screensaver behaviour |

Resolution adapts on its own: the renderer watches frame cost and moves up or
down a five-rung quality ladder, but only ever between attractors, where the
change is hidden by the fade.

## How it works

**State.** One `RGBA32F` texture, `steps` wide by `particles` tall. Texel
`(column, row)` is where trajectory `row` was at trail slot `column`. Columns are
a ring buffer.

**Integration.** Each frame a fragment shader reads the head column, takes a
4th-order Runge–Kutta step through the attractor's derivative — compiled into the
shader from the system's own GLSL source — and writes a one-pixel-wide column,
which is then blitted back into the ring. Trajectories that escape are pulled
back along their ray; ones that go non-finite are re-seeded. A map is iterated
instead, and the shader is compiled per system with its dimension, flow-or-map
and wrapping baked in.

**Drawing.** Every segment and every joint is an instanced quad whose corners the
vertex shader places in *screen* space, so stroke width is in pixels regardless of
depth. Joints are drawn first as discs and the segments over them, which leaves
exactly the wedge a corner needs plus round caps at the ends. Coverage comes from
an SDF resolved by alpha-to-coverage against the multisampled framebuffer, so the
whole pass stays opaque and depth-tests against itself without sorting.

**Framing.** The notebook hand-tuned a view transform per attractor. Those are
kept, but after each system settles its trail buffer is read back and the camera
fits a bounding sphere around the 98.5th percentile of it — so a sprawling system
gets a hall and a compact one gets a room, and one escaping particle cannot drag
the camera into the next county.

## Layout

```
index.html                 page shell, overlay, styling
src/attractors.js          Reusser's 43 systems (generated), merged with dysts
src/dysts.js               86 systems from dysts (generated)
src/lie-attractors.js      Lie brackets of dysts pairs (generated)
src/catalog.js             the named sets: classic, lie, all
src/simulation.js          state texture, RK4 integrator, spin-up
src/lines.js               instanced trail renderer
src/stage.js               the grid room and floor
src/camera.js              orbit camera and sphere fitting
src/director.js            playlist, palettes, transitions
src/palettes.js            15 colour schemes
src/scene.js               frame composition
src/format.js              GLSL derivatives -> readable equations
src/jacobian.js            which Jacobian entries are nonzero, and the grid
src/main.js                loop, quality ladder, input
bin/attractors             kiosk launcher
bin/serve.py               static server with /__quit and /__flag endpoints
tools/gen-attractors.mjs   regenerate src/attractors.js from the notebook
tools/gen-dysts.py         regenerate src/dysts.js from the dysts package
tools/check-dysts.mjs      check the generated GLSL against sympy
tools/build-single.mjs     bundle to dist/attractors.html
tools/lie_pairs.py         build Lie brackets of dysts pairs with autoLie
tools/lie-pairs.json       the brackets kept so far (source of the JS)
tools/flagged.py           list the systems flagged with C
third_party/autoLie        submodule: Lie derivatives and brackets
```

To re-derive the attractor table from the source notebook:

```sh
curl -sL "https://api.observablehq.com/@rreusser/strange-attractors-on-the-gpu-part-2.js?v=4" -o notebook.js
node tools/gen-attractors.mjs
```

## Requirements

WebGL2 with `EXT_color_buffer_float` (float render targets), which every current
desktop browser has. `python3` for the launcher's static server, and `swayidle`
only if you want the idle trigger.

## Credit

All forty-three systems, their parameters, the view transforms, the quasirandom
seeding and the grid room are Ricky Reusser's, from
[*Strange Attractors on the GPU, Part 2*](https://observablehq.com/@rreusser/strange-attractors-on-the-gpu-part-2)
(and [Part 1](https://observablehq.com/d/ab6cd8bb0137889c), which explains the
simulation properly). Each attractor's own paper is cited in the overlay.

The other eighty-six systems, their equations, parameters, initial conditions,
characteristic periods, descriptions and citations come from William Gilpin's
[dysts](https://github.com/williamgilpin/dysts) (Gilpin, *Chaos as an
interpretable benchmark for forecasting and data-driven modelling*, NeurIPS
2021). The GLSL translation, pacing and views are generated here.

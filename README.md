# AlgoVerse

> The VS Code for Algorithms and Data Structures.

An interactive simulation platform for understanding algorithms and data structures from the
inside. Not a gallery of animations - a debugger. Build a structure, run an operation, then step
through every internal change, inspect memory, scrub the timeline, and compare versions.

## Status

**Early development, but usable.** The application runs: pick a structure, type commands, and step
through every internal change.

```
pnpm install
pnpm dev            # the app, at http://localhost:5173
pnpm check          # type-check, then every package's property tests
pnpm demo           # render a scrubbable page to demo/index.html
```

Requires Node 22.18 or newer. Packages run directly as TypeScript with no build step; only the
application is bundled.

In the app: choose a structure on the left, type a command below the canvas, then scrub the
timeline at the top. `Space` plays and pauses, arrow keys step, `Shift` with them jumps operation
to operation. Drag the canvas to pan and scroll to zoom - a structure with many versions is wider
than any panel - or press **fit** to frame the whole thing.

Click a node to inspect it, or `Tab` into the canvas and walk it with the arrow keys: `Enter`
selects, `Escape` clears, and walking to a node that is off-screen brings the camera with it.
Nothing on the canvas is distinguished by colour alone - the pips down a node's left edge count
which generation or partition it belongs to.

Tick **quiz** to be asked what the algorithm does next at points in what you have run. Where a
structure has challenges, tick **challenge** to be shown a target and rebuild it within a budget
of commands. Tick **cost** to see an operation's measured time and memory against what it claims.
Every frame is reconstructed from the event log rather than read out of the plugin, so scrubbing
backwards shows what a node *was*, not what it became.

`pnpm demo` writes the same thing to a standalone page with no server, at `demo/index.html`.

There is also an early layout prototype at `spike/segment-tree-visual/index.html`, kept for
comparison. It predates the engine and hardcodes its data.

## The core idea

Algorithms never touch the UI. They emit events.

```
Operation  →  Event log  →  Reducer  →  Scene  →  Renderer
```

An operation runs to completion synchronously and returns its full event log. Nothing sleeps,
nothing animates itself. Playback is then pure presentation: the visual state at step *N* is
`fold(events[0..N])` through a pure reducer, with periodic keyframes so scrubbing stays fast.

That single decision is what makes stepping backward, timeline scrubbing, replay, saving, and
sharing all fall out of the same mechanism instead of needing four separate implementations.

## Architecture

Four packages, split along the seams that actually matter:

| Package | Responsibility | State |
| --- | --- | --- |
| `core` | Event types, event log, pure reducer, keyframes, playback, command parser, layout, seeded RNG | working |
| `plugin-sdk` | The algorithm plugin contract, plus a conformance kit every plugin runs | working |
| `plugins/*` | One package per algorithm or data structure | 31 structures, from segment tree to suffix trees |
| `renderer` | Turns a positioned scene into pixels. Knows nodes, edges, camera - nothing else | SVG working, with pan and zoom |

Plus `apps/web`, the application shell: sidebar, canvas, console, inspector, statistics, and the playback timeline.

Three layers, not two: a **plugin** declares semantic structure and a layout hint, **core/layout**
turns that into coordinates, and the **renderer** draws coordinates. Plugins stay free of pixel
math; the renderer stays free of algorithm knowledge.

The simulation engine contains no algorithm-specific logic, and the console derives its grammar,
autocomplete, and help text from each plugin's declared commands. Adding an algorithm means
adding a plugin - no engine changes.

See [docs/architecture.md](docs/architecture.md) for the plugin contract, the event model, and
the reasoning behind each decision.

## Repository layout

```
algoverse/
├── .github/workflows/       runs pnpm check on every push and pull request
├── .githooks/               opt-in pre-commit hook; enable with `pnpm hooks`
├── apps/
│   └── web/                 application shell
├── packages/
│   ├── core/
│   ├── plugin-sdk/
│   ├── renderer/
│   └── plugins/
├── docs/
└── spike/                   early prototypes, kept as evidence for the architecture record
```

## Roadmap

| Phase | Scope |
| --- | --- |
| 1 | Persistent segment tree - build, point and range update, sum/min/max query, kth descent, version timeline, version comparison, memory sharing, playback, statistics, explanations |
| 2 | Persistent BIT (prefix, range, kth) and its range-update twin, treap, trie and BST - **complete** |
| 3 | AVL and red-black (with kth and rank), B-tree, B+ tree and splay - **complete** |
| 4 | Graphs - DFS, BFS, Dijkstra, SCC, topological sort, Prim and Kruskal, bridges and articulation points - **complete** |
| 5 | Strings - suffix array, KMP, the Z algorithm, Rabin-Karp, Aho-Corasick, the suffix automaton and the suffix tree - **complete** |
| 6 | Heavy-light decomposition, Euler tour tree, Li Chao tree, link-cut tree, wavelet tree and merge sort tree - **complete** |
| Learning | Quiz mode, derived from the event log for every structure; challenge mode, with targets for the BST, AVL, red-black, segment tree and trie; plus a binary heap - **complete** |
| Finishing | Deletion for the B-tree, B+ tree, splay tree and trie; a camera; keyboard navigation of the canvas, and redundant encoding for everything colour was saying alone; measured memory cost beside measured time; golden event logs - **complete** |

Phase 1 also ships a deliberately trivial second plugin. One plugin proves nothing about an
abstraction; two expose most of its leaks.

## Technology

In use today: React, TypeScript, Vite, Tailwind CSS and Zustand, on pnpm workspaces. Rendering is
hand-written SVG behind a renderer interface. Tests are plain TypeScript files run directly by Node
- every package exposes `check`.

Deliberately not yet adopted, to keep the dependency surface honest:

| Planned | Why not yet |
| --- | --- |
| Turborepo | Nothing takes long enough to need caching |
| Vitest | The `check` scripts run in under a second with no runner |
| Playwright | Worth adding once the interface stops changing weekly |
| shadcn/ui | Only a handful of controls exist so far |
| D3 | Layout is hand-written and stayed that way. `d3-hierarchy` cannot express the per-slot fanning that keeps versions of one node aligned, and `d3-force` is seeded where every picture here must be reproducible from a link |

Everything runs in the browser. A session autosaves to local storage, and **share** puts the whole
thing in a link - the commands, not the structure, so replaying restores the full timeline. A
backend arrives only when accounts or collaboration require one.

## Contributing

The plugin contract is the extension point. A new algorithm should need no changes to `core`,
`renderer`, or `apps/web` - if it does, the contract is wrong and that is the bug worth fixing.

Engine changes need tests. Two kinds carry the weight: golden-file snapshots of event logs, and
property tests that check a structure against a naive reference model over random operation
sequences.

```
pnpm check     typecheck, then every package's check files - 46 of them, 31 of those plugins
pnpm demo      regenerate demo/index.html, and fail on layouts that drop edges
pnpm build     compile the application
pnpm hooks     enable the pre-commit hook that refuses conflict markers
```

`pnpm check` is what CI runs, on Node 22 and 24, followed by `pnpm build` and `pnpm demo`. It is
the only thing in the repository that can tell you a red-black tree is unbalanced, so it is worth
running before pushing rather than after.

Golden event logs live in `apps/web/fixtures`. A diff there is a change to what someone will see
on the canvas, which is the one kind of regression a property test cannot notice; read it, and if
it is intended, `UPDATE_GOLDEN=1 node apps/web/src/golden.check.ts` records it.

`render.check.ts` is the one check that needs a bundler: it builds the component tree, renders it
and reads the markup, because nothing else would notice a component that throws or a panel that
renders nothing.

Requires Node 22.18 or newer. The check files are run as `node file.ts` with no flags, and 22.18
is the first version that strips types without being asked to.

## License

[MIT](LICENSE). Use it, teach with it, fork it; keep the copyright notice.

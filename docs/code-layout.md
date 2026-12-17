# Code layout

Back to the [README](../README.md).

Where the code lives, and where a new feature's pieces go. The office used to grow by adding to the middle of a few big files: the server's message switch, the page's key handler, its frame loop and its store. Each of those is a registry now, and a feature is a folder of its own plus one line in each list it joins. If a change has you editing the middle of `main.ts`, `server.ts`, the store or `protocol.ts`, it probably belongs somewhere else.

There are three parts: `src/client` (the page, built by Vite, with three.js), `src/server` (Node) and `src/shared` (types and pure code both use, with no Node imports).

## Client

### `main.ts` and the context

`src/client/main.ts` is the install list: it makes the scene, calls each part's `install…(ctx, …)` in turn, and boots. The order is the order everything registers in (messages, keys, ticks, store topics), and it's kept on purpose, so a new feature's line goes at the end of its group unless it has to come before something.

Every part gets `ctx`: the `Ctx` type in `core/context.ts`, built by `createCtx` in `core/ctx.ts`. It has the scene, the camera, the player, the socket (`net`), sound, settings, what you're holding, the hint bar, `shake`, and the registries. A feature imports `Ctx` as a type and never imports `main.ts` (a test checks). When a part needs another one, it says which: a small `deps` object of callbacks that `main.ts` passes in (`GongDeps` in `features/gong/index.ts`), or a `Pick` of `Parts` (`core/parts.ts`, every part `main.ts` makes, by name). Parts are only read when something happens, never while installing, so a part can reach one installed after it.

### The registries

They're in `core/registry.ts`, and each is a field of `ctx`. Every registration hands back an `Off` that takes it out again.

| Registry | What it's for |
| --- | --- |
| `ctx.messages` | Server messages. `on(type, fn)` runs `fn` once the store has applied the message (`'before'` as a third argument: before it has); `onAny(fn)` runs on every message. |
| `ctx.keys` | Key presses. `add(stage, fn)` for the stages before the office's own keys (`guard`, `activity`, `emote`), and `bind({ code, when, run })` for a key of the office's own. |
| `ctx.ticks` | What runs each frame. `add(phase, fn)`, where the phases run in `TICK_PHASES` order: `pre`, `steer`, `vehicles`, `move`, `moved`, `play`, `me`, `others`, `world`, `env`, `aim`, `hud`, `render`. Within a phase, ticks run in install order. |
| `ctx.activities` | Something you're in the middle of that takes over the controls (the ladder, the golf tee, a car). It gets keys before the office's own, draws the hint bar, and is stopped by `stopAll(why)` when you start something else. Its place among the others is `ACTIVITY_ORDER` in `core/ctx.ts`. |
| `ctx.interactions` | What each kind of thing you can use does: `define(kind, { reach, hint, use })`, once per kind. |
| `ctx.view` | What what you're doing does to your view each frame: something you hold on to, the field of view, covering the screen, or a filter (the drunk vision). |
| `ctx.windowOpened` | What lets go when a window opens (a shot being wound up, the emote wheel). |
| `ctx.usables` | Things to use that aren't part of the building and move about (the pictures, the dog, the ball): what each has to use, and what the aim can land on. |

`tests/client-registry.test.ts` pins how each one orders and dispatches.

### Folders

- **`features/<name>/`** is the home of a feature. `index.ts` has its `install<Name>(ctx, deps)`, and beside it is whatever it needs: `controller.ts` (what it does with you), `world.ts` (its 3D things), `sound.ts` (its sound recipes), `ui.ts` and `ui.css` (its window). `features/workers/` is the one without an `index.ts`: its install functions are in `actions.ts` and `views.ts`. `tests/client-structure.test.ts` checks `main.ts` calls every feature's install function once.
- **`core/`** is the office's own parts that aren't a feature: the renderer and scene (`scene.ts`), the frame loop (`loop.ts`), the building's maps (`worlds.ts`, `maps.ts`), floors and the elevator (`travel.ts`), arriving (`arrival.ts`), where you are (`place.ts`), and the hint bar (`hintbar.ts`, with the pieces every hint is made of in `hint.ts`).
- **`input/`** is the keyboard (`keyboard.ts`, which hands every press to `ctx.keys`), aiming and clicking (`pointer.ts`), and windows and the game taking turns with both (`focus.ts`).
- **`state/`** is the store. `store.ts` declares the core fields (who you are, the people, the floors, and the floor you're on with its workers, screens, boards and queue), and `core.ts` keeps them up to date. Everything else is a slice in `state/slices/`: a module that adds its fields and topics to `Store` and `Topics` (`declare module '../store'`), sets where they start (`init`), and says what it takes in from each server message (`on`) and from each floor you arrive on (`enter`). Slices run in the order of `SLICES` in `state/slices/index.ts`, which is the order their topics fire in, so a new one goes at the end. Features follow a topic with `store.on('<topic>', fn)`. What the browser remembers between visits is `persist.ts`.
- **`ui/`** is the app shell: the HUD, the menu and the windows (settings, the palette, terminals, changes, the queue, and the GitHub windows in `ui/github/`). Each module imports its own stylesheet (`import './palette.css'`), as a feature's `ui.ts` does (`import './ui.css'`).
- **`world/`** is the engine and the scenery: toon materials and shapes (`toon.ts`), the characters (`world/character/`), the office floor (`world/office/`), the castle (`world/castle/`), the space station (`world/station/`), the scenic loop, the sky and the city. The types they share (what you bump into, what you can use, the seats, `Office`) are in `world/types.ts`.
- **`sound/`** is the office's sound. `OfficeSound` (`sound/index.ts`, the `ctx.sound` every part uses) is a facade over `AudioCore` (`sound/core.ts`: the audio context, its buses, where your ears are) and the recipes, each in a file of its own, here (`weather.ts`, `steps.ts`) or in its feature's folder (`features/gong/sound.ts`).
- **`shared/`** (`src/client/shared/`) is what the 3D office and the 2D view at `/lite` both use: the tab title and hiring. The 2D view loads no three.js and nothing from `core/`, `features/`, `input/`, `world/` or `player/`; `tests/client-structure.test.ts` follows `lite.ts`'s imports to check.

### Stylesheets

`style.css` is the 3D office's sheet. It pulls in `styles/base.css` (the colors, the reset, panels, buttons and the window frame, which the 2D view's `lite.css` loads too), `styles/hud.css` and `styles/loading.css`. Every other sheet sits next to its module and comes in with it. A module's sheet loads in no fixed order against `base.css`, so a module rule that overrides a base rule of the same specificity has to be more specific, or live at the end of `base.css` with the others there.

## Server

- **`server.ts`** is the composition root: `startServer` builds the office's context a stage at a time, starts the hook server, opens the floors, and hands the context to the HTTP handler and the WebSocket.
- **`office/`** is that context (`Ctx` in `office/context.ts`: the building-wide services, sending to browsers, the floors, the people in the office, going between floors, and the checks before something happens) and the pieces that make it.
- **`ws/`** takes the sockets. Each domain's messages are handled in `ws/handlers/<domain>.ts`, a map from message type to handler that `satisfies HandlerMap<ItsClientMsg>`, and `ws/handlers/index.ts` puts them all in one `HandlerMap<ClientMsg>`: a message type with no handler, or a handler for a type that doesn't exist, fails the typecheck. The same file lists the features that keep something per person on a floor (`features`: what each lets go of when someone is `leaving` a floor, and once their socket has `closed`) and the pieces of what someone arriving on a floor is sent (`views`, one for each field of `FloorView`, put together by `office/views.ts`).
- **`http/`** answers HTTP from a route table. Each file in `http/routes/` exports its routes, and `http/routes/index.ts` lists them in the order they're tried. Every route says its `auth` (`public`, or `session` for a signed-in browser), and the `Route` type won't let you leave it out.
- **`hooks/`** is the loopback-only hook server the workers call: their agents' hook events (`/hooks/<provider>`), the board agents' queue (`/office/queue`) and `office-workers` (`/office/workers`).
- **`workers/`** is the worker manager (`WorkerManager` in `workers/manager.ts`) and its pieces: worktrees, pull requests, tasks, terminals, ACP workers, and saving to `workers.json`. `src/server/workers.ts` re-exports it for the modules that imported it from there.
- **`providers/`** holds one adapter per agent CLI (see [Adding an agent provider](#adding-an-agent-provider)).
- **`tunnel/`** is `agent-office tunnel`, the one part that runs on someone's own computer instead of the office's: it asks the office for the workers' web servers (`/api/services`, in `http/routes/services.ts`) and listens on each one's port there. It imports nothing from the office but what the two say to each other (`tunnel/wire.ts`) and the cookie's name.

The rest of `src/server/` is a module per service or per thing a floor keeps (`dog.ts`, `jukebox.ts`, `queue.ts`, `meetings.ts`), made by the office or by each `Floor` (`floor.ts`). `building-store.ts` reads and writes `floors.json`.

- **`integrations.ts`** wires the office's built-in connections into the core (`Integrations`, on `Ctx`): OpenFox (`openfox/`: projects as floors, tasks on the boards and the queue, dev servers, the openfox agent provider), GitHub & GitLab projects (`git-projects/`: multi-repo issues, pull requests and their config in a checkout's `.agent-office/git-projects.json`), and Jira boards (`jira/`: a custom board of User Stories, its config in `.agent-office/jira.json`). There is no plugin system: each one is in the core module it lives in, and `integrations.ts` is where they are put together.
- **`connectors.ts`** holds the small interfaces the integrations implement (`IssuesSource`, `PullsSource`, `QueueSource`, `ServicesSource`, `BoardSource`), which `Floor` and `office/` ask for (see [Integrations](#integrations)).
- **`openfox/`** is the OpenFox client (`client.ts`, HTTP to OpenFox's API, its base URL from `OPENFOX_PORT` or `OPENFOX_AGENT_OFFICE_BRIDGE`), `floors.ts` (`OpenFoxFloorProvider`: OpenFox projects → `FloorDef[]`, starred first, and `createFloor`), `floor-merge.ts` (merges OpenFox's floors into the building's own, never swapped for them), `issues.ts` (tasks → `GhIssue`), `queue.ts` (tasks ↔ the queue), and `services.ts` (dev server / multi-repo services on a floor's Services board). The `openfox` agent provider's metadata is in `shared/providers.ts`, its adapter in `providers/openfox.ts`.

## Integrations

The office's sources for boards, floors, services and the queue are held by `Integrations` (`integrations.ts`), not by any plugin system:

- **An agent provider**: the `openfox` provider is one of `AGENT_PROVIDERS` in `shared/providers.ts` (its `PROVIDER_META` entry: bin, `hooksAs`, usage), and its adapter is `providers/openfox.ts`. `agentProviders()` offers every known provider, `custom` only when it's the configured `--agent`.
- **A session page**: a provider hook may report `web_url` (or `embed_url`) for the session it started; the office keeps it as `WorkerInfo.sessionUrl` and the worker's terminal opens it as a tab. What is at the address is the provider's business.
- **Floors** (`integrations.ts` → `openfox/floor-merge.ts`): OpenFox's projects are merged into the building with `mergeFloors`, never swapped in. A floor stays the same one when it is the same checkout, or the id OpenFox keeps for it. `floor.repos`/`floor.add` list the office's `gh` repos unless OpenFox is there to answer.
- **Services** (`integrations.listServices`): `createLateServices` publishes OpenFox's rows beside the ones the office's own port scan finds, on their own timer, so its rows come and go as it starts and stops things.
- **An issues board** (`integrations.issues`): `github.ts` uses the sources' rows when they have any, and asks `gh` when they have none, so a project they don't cover still shows its issues and the board's Refresh still means something. Pull requests are the git-projects source (`integrations.pulls`).
- **Projects settings** (`/api/git-projects/projects`, `http/routes/projects.ts`): GET lists a floor's GitHub & GitLab projects (`integrations.listProjects`), POST saves them (`integrations.saveProjects`). The client's ⚙️ Settings button on the boards uses it.

## Shared

- **`protocol.ts`** is the wire protocol. It puts the domain files in `protocol/<domain>.ts` back together (`export *`) and makes the `ClientMsg` and `ServerMsg` unions every frame is one of. Keep `import type` between domain files: some name each other's types (`floors.ts` and `presence.ts` do), which only type imports can do without a cycle at run time.
- **`providers.ts`** is the provider table: every agent a worker can run, and what the office knows about each.

The rest is data and pure code both sides use: the floor's layout, maps (`shared/maps/`), the sun, the garage and so on.

## Adding a feature

A new feature adds files of its own and one line in each list it joins. For something on the floor that everyone there sees and uses, that's:

1. **Its messages** in a protocol domain file (`src/shared/protocol/toys.ts`, say). A new domain file also goes in `protocol.ts`: its `import type`, its `export *` and its members of the unions.
2. **A server handler file**, `src/server/ws/handlers/<name>.ts`, and its line in `handlers` in `ws/handlers/index.ts`. If it keeps something per person, its `FeatureHooks` go in `features` there; if people arriving on a floor need its state, that's a field of `FloorView` (`protocol/floors.ts`) and its piece in `views`. What a floor keeps is a module of its own in `src/server/`, which `Floor` makes.
3. **A state slice**, `src/client/state/slices/<name>.ts`, and its line at the end of `SLICES` in `state/slices/index.ts`.
4. **`src/client/features/<name>/`** with its `install<Name>(ctx, deps)`, and its line in `main.ts`. If another part needs what it returns, a line in `Parts` (`core/parts.ts`) too.
5. **What you can use.** The file that calls `ctx.interactions.define('<kind>', …)` also adds the kind, by augmenting `InteractKinds` in `world/types.ts` (`declare module '../../world/types'`); `tests/client-registry.test.ts` checks every kind is defined once, in the file that adds it. Something that stands in the office is a fixture: `export const <name>: Fixture<'<field>'>` in its `world.ts`, which adds the field it gives `Office` to `OfficeHandles` the same way, and a line in `floorPlan()` in `world/office/build.ts` (which won't typecheck while a field in `OfficeHandles` has no fixture giving it). `features/gong/` does both.
6. **A help row** in `HELP_ROWS` in `src/client/ui/help.ts`.
7. **A sound recipe** in its `sound.ts` (a function or class that takes the `AudioCore`), and the method on `OfficeSound` that plays it.
8. **Its CSS** next to its ui module, imported from there.

Its HTTP routes, if it has any, go in `http/routes/`, and its tests in `tests/`.

## Adding an agent provider

One adapter file in `src/server/providers/`, one entry in `PROVIDERS` in `src/server/providers/index.ts`, and one row in `src/shared/providers.ts` (its id in `AGENT_PROVIDERS`, its entry in `PROVIDER_META`). The typecheck fails until all three are there. Its row says which models and efforts it takes and how the hire dialog asks for them; one whose CLI lists its models gets a lister in `src/server/models.ts` too. What reads them, and the one place that still names providers one by one, are in [Provider seams](dsh-acp-integration.md#provider-seams).

## The size guard

`tests/size.test.ts` holds every `.ts` and `.css` file under `src/` to 600 lines. It asks `git ls-files` for them (tracked, and new ones that aren't ignored) rather than walking the folder, so a worktree checked out inside the repo can't trip it. The files that were longer when it came in are listed in `CEILINGS`, each with the length it had then: they may shrink, but never grow past it. Once one is down to 600 lines or fewer, or gone, the test fails until you take it off the list, so the list only gets shorter.

When it fails, split the file along the registries: a feature's code goes in its folder, a message handler in its domain's file, a tick or a key in the feature it's for, and what the page keeps of it in its own slice. Raising a ceiling, or adding a file to the list, only hands the problem to the next person, so the honest way to make room is to split the file. When you shrink a listed file, lower its ceiling to its new length in the same change, so it can't grow back.

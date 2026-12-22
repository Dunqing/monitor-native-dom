// Runs projects' own Vitest browser-mode tests on native-dom, through
// @native-dom/vitest/browser installed by bench:real:install, or on Chromium
// through the project's own browser project, and reports pass counts and wall
// times. It is a correctness harness: it times single runs only for reference.
// The rotating timing scripts (Chromium, native-dom and an A/A copy) are on
// the research branch.
//
//   bench:browser -- [--project=vuetify,preact] [--mode=native-dom,chromium]
//                    [--runs=N] [--json[=<path>]] [--shard=i/n] [--allow-debug-binding]
//                    [--env=KEY=VALUE] [--memory] [--playwright-browsers=/opt/pw-browsers]
//
// Set the checkouts up with bench:real:setup (their dirs are the project names,
// and vueuse-browser for VueUse) and install native-dom with a binding built
// with layout (the default build). The configs in benchmarks/browser-mode-configs are
// copied into each checkout before its runs.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import {
  findPackage,
  linkNativeDomForSuite,
  nativeDomInstallRoot,
  projectRoot,
  realworldRoot
} from "./realworld-native-dom.js";
import {
  countTimeouts,
  failedVitestTests,
  hasUnhandledErrors,
  unhandledErrorOrigins,
  parseTestCounts,
  parseWorkload,
  splitFailedTests,
  type TestCounts
} from "./realworld-output.js";
import { type NativeBinding, checkNativeBinding } from "./realworld-install-check.js";
import { parseEnv, threadEnv } from "./realworld-env.js";
import { type PeakMemory, pssIntervalMs, startPeakMemorySampler } from "./realworld-memory.js";
import { splitOption } from "./cli.js";
import { realmArgs } from "./benchmark-pool.js";
import { type Shard, parseShard, shardArgument } from "./realworld-shard.js";
import { readRealworldRepos, suiteCheckout } from "./realworld-repos.js";

type Mode = "native-dom" | "chromium";

interface BrowserProject {
  name: string;
  /** The checkout under the real-world root (see realworld-repos.json). */
  checkout: string;
  /** Where Vitest runs, relative to the checkout. */
  cwd: string;
  /**
   * The native-dom config, relative to cwd. The files of
   * benchmarks/browser-mode-configs/<name> go to its directory.
   */
  config: string;
  /** Arguments that select the project's own Chromium browser project. */
  chromiumArgs: string[];
  /** Optional wrapper for applying exclusions to an inline Vitest project. */
  chromiumBenchmarkConfig?: string;
  env?: Record<string, string>;
  /** Files left out in every mode, with why. */
  excludedFiles?: { glob: string; reason: string }[];
  /** Exclusions shared by timed modes, but still exercised by standalone compatibility runs. */
  benchmarkExcludedFiles?: { glob: string; reason: string }[];
  /**
   * Tests that fail for a known reason, by full name (describe blocks and title joined by " > ",
   * without the file). They are skipped in every mode, so every mode runs the same tests.
   */
  knownFailures?: BrowserKnownFailure[];
}

interface BrowserKnownFailure {
  tests: string[];
  reason: string;
  /** The modes the tests fail in; documents a skip, and scopes an accepted failure. */
  modes?: Mode[];
  /**
   * Run the tests instead of skipping them, and accept their failure in `modes` (every mode when
   * unset): for flaky tests, which then keep running everywhere else.
   */
  runInPlace?: boolean;
}

const baseUiSolid: BrowserProject = {
  name: "base-ui-solid",
  checkout: "base-ui-solid",
  cwd: ".",
  config: "vitest.package.config.mts",
  chromiumArgs: [
    "--project",
    "base-ui-solid (chromium)",
    "--project",
    "@base-ui-solid/utils (chromium)"
  ],
  env: { VITEST_ENV: "chromium", TZ: "UTC" },
  knownFailures: [
    {
      tests: ["NumberField parse > parseNumber > maps the full Arabic-Indic digit range"],
      reason:
        "it.skipIf(!isJSDOM): the project's isJSDOM check comes out differently under native-dom and in Chromium, so one side ran it and the other skipped it (benchmark run #23)"
    },
    {
      tests: [
        "NumberField parse > parseNumber > does not read a hyphen inside a unit label as a minus sign",
        "NumberField parse > parseNumber > strips a label that contains a shorter label of the same format",
        "NumberField parse > parseNumber > strips a label that contains a format control character"
      ],
      reason:
        "it.skipIf on Intl output (Irish acre, Akan gram, Sinhala AMD labels): Node's full ICU data runs them, Chromium's reduced locale data skips them (checked on Chromium 158), so the sides ran different tests (benchmark run #26)"
    }
  ]
};

const projects: BrowserProject[] = [
  {
    // Vitest 4.1 moved to 5.1.2 by its setup script. Its custom commands use
    // Playwright, so vuetify-commands.ts registers in-process versions; without
    // them every test is skipped.
    name: "vuetify",
    checkout: "vuetify",
    cwd: "packages/vuetify",
    config: "vitest.package.config.ts",
    chromiumArgs: ["--project", "browser"],
    knownFailures: [
      {
        tests: [
          "VAudio > should follow srcObject changes after mount",
          "decodePeaks > should bucket a whole-file decode by the known duration",
          "decodePeaks > should skip a whole-file decode when the duration is unknown or too long",
          "VVideo > should mount and assign a srcObject set after mount"
        ],
        reason:
          "native-dom has no Web Audio API (AudioContext, OfflineAudioContext, BaseAudioContext); out of scope by the user's decision (native-dom t638, t692)"
      },
      {
        tests: [
          "VAlert > color > supports default color props",
          "VAutocomplete > should work with objects when using multiple and item-value",
          "VBadge > max > should add a suffix if the content value is greater than the max value",
          "VBtn > color > supports default color props",
          "VCombobox > prefilled data > should work with objects when using multiple and item-value",
          "VCommandPalette > Keyboard Navigation > should expose the highlighted item on the search input",
          "VCommandPalette > Slots > should execute an item rendered from the item slot props on click",
          "VCommandPalette > Slots > should focus, filter, navigate and execute from a custom input bound to the input slot props",
          "VDateInput > format hint > should drop a section its locale names with a logogram",
          "VFileInput > should show number of files",
          "VFileInput > should show total size of files in counter",
          "VHotkey.tsx > Component Rendering with Special Keys > should render sequence with literal symbols",
          'VHotkey.tsx > Key Parsing > should handle "then" keyword in key combinations correctly',
          "VHotkey.tsx > Key Parsing > should handle case-insensitive sequence patterns",
          "VHotkey.tsx > Key Parsing > should handle various sequence patterns correctly",
          "VHotkey.tsx > Key Parsing > should treat - as separator when between alphanumeric characters",
          'VHotkey.tsx > Platform-specific Rendering > should fall back to text when displayMode is "icon" on non-Mac platforms',
          "VHotkey.tsx > Space Key Rendering > should fall back to text for space on PC in icon mode",
          "VHotkey.tsx > Space Key Rendering > should fall back to text for space on PC in symbol mode",
          'VHotkey.tsx > Space Key Rendering > should render the word "Space" in text mode, not an empty character',
          "VHotkey.tsx > Text-only Key Configuration > should fallback to text when only text is provided in key config (icon mode)",
          "VHotkey.tsx > Text-only Key Configuration > should fallback to text when only text is provided in key config (symbol mode)",
          "VHotkey.tsx > Text-only Key Configuration > should render text value when only text is provided in key config (text mode)",
          "VHotkey.tsx > Visual Rendering > should handle sequence separators correctly in visual output",
          "VPagination > should still measure a container that is too small",
          "VSelect > prefilled data > should work with objects when using multiple and item-value",
          "VTreeview with plain items and props registration > should return correct isOpen state in prepend slot",
          "VTreeview with plain items and render registration > should return correct isOpen state in prepend slot",
          "VTreeview with reactive items and props registration > should return correct isOpen state in prepend slot",
          "VTreeview with reactive items and render registration > should return correct isOpen state in prepend slot"
        ],
        reason:
          "fails in every environment including Chromium: Vitest 5.1.2's toHaveTextContent matches the whole text exactly; remove once Vuetify updates these tests (native-dom t692)"
      },
      {
        tests: ["VInfiniteCarousel > runs the loop the other way when reversed"],
        modes: ["native-dom"],
        reason:
          "skipped in every mode, so a timed-out round can't skew Vuetify's timing; flaky on native-dom: animation frames run on the next macrotask (~1.7 ms apart, sometimes ~0.5 ms; Chromium ~16.7 ms), and the test parks the loop 1 ms before its rollover and assumes two frames pass it; 2 of 60 realm runs time out (native-dom t692)"
      },
      {
        tests: [
          "VInfiniteCarousel > with motion > pauses in place and keeps its position through a rebuild"
        ],
        modes: ["chromium"],
        reason:
          "skipped in every mode, so a timed-out round can't skew Vuetify's timing; timing-dependent carousel motion test, flaky on Chromium (2 of 6 full local Chromium runs in native-dom t692, and monitor run #22)"
      }
    ]
  },
  {
    name: "bits-ui",
    checkout: "bits-ui",
    cwd: "tests",
    config: "vitest.package.config.ts",
    // The project retries 3 times in Chromium; every mode runs with none.
    chromiumArgs: ["--project", "browser", "--browser", "chromium", "--retry=0"],
    knownFailures: [
      {
        tests: [
          "should handle ArrowLeft navigation correctly",
          "should correctly replace characters when navigating back with ArrowLeft and typing"
        ],
        reason:
          "flaky on native-dom: bits-ui selection-sync timers race selectionchange (native-dom t642, t653)"
      },
      {
        tests: [
          "should respect the `interactOutsideBehavior` prop",
          "should open nested context menus",
          "singleton: should support imperative tether open/close",
          "singleton: controlled mode should support programmatic trigger changes"
        ],
        reason:
          "flaky on Chromium (11, 7, 7 and 2 of 12 rounds in benchmark runs #22 and #23): each asserts a popup bits-ui closes moments later (the link preview when the pointer leaves it, the outer context menu once the nested one opens, a moved tooltip after its 10 ms outside-press debounce), and passes only when the assertion runs first. native-dom closes the same popups and passes on timing (native-dom t715)"
      },
      {
        tests: [
          "singleton: should use instant-open state (no enter animation) when sliding between triggers within skipDelayDuration window"
        ],
        reason:
          "flaky on Chromium (11 of 12 rounds): the mouse left on trigger-2 by the previous test gets pointerenter when the next render puts trigger-2 under it, which starts the tooltip's 50 ms open delay before the test hovers trigger-1, and trigger-1 then opens instant-open when that delay wins. native-dom does the same since 1741019 (t718), but its hover reaches trigger-1 before the delay ends, so it passes on timing (native-dom t715, t718)"
      },
      {
        tests: [
          "Hidden Until Found Behavior > should call onValueChange when beforematch event opens the accordion",
          "Collapsible  > Hidden Until Found Behavior > should call onOpenChange when beforematch event opens the collapsible"
        ],
        reason:
          "flaky on Chromium (1 of 12 rounds each in benchmark run #23): the test waits a fixed 10 ms for the state update (native-dom t715)"
      }
    ]
  },
  {
    name: "umbraco-ui",
    checkout: "umbraco-ui",
    cwd: ".",
    config: "vitest.package.config.ts",
    // The upstream CI config also enables Firefox and WebKit. Match the native-dom
    // config and the browser installed by the benchmark job.
    chromiumArgs: ["--browser=chromium"]
  },
  {
    name: "bootstrap",
    checkout: "bootstrap",
    cwd: ".",
    config: "js/tests/vitest.package.config.mts",
    chromiumArgs: ["--config", "js/tests/vitest.config.mts"],
    excludedFiles: [
      {
        glob: "js/tests/unit/collapse.spec.js",
        reason: "recurses until the stack overflows on native-dom, and the run never ends"
      }
    ]
  },
  {
    name: "preact",
    checkout: "preact",
    cwd: ".",
    config: "vitest.package.config.mjs",
    chromiumArgs: ["--project", "1 (chromium)"]
  },
  {
    name: "vueuse",
    checkout: "vueuse-browser",
    cwd: ".",
    config: "vitest.package.config.ts",
    chromiumArgs: ["--project", "browser (chromium)"],
    chromiumBenchmarkConfig: "vitest.chromium-benchmark.config.ts",
    benchmarkExcludedFiles: [
      {
        glob: "packages/integrations/useIDBKeyval/index.browser.test.ts",
        reason: "requires IndexedDB, which native-dom does not implement"
      },
      {
        glob: "packages/core/useWebSocket/index.browser.test.ts",
        reason:
          "the shared fake timers return browser timer IDs, but Node's Undici WebSocket calls unref() on them"
      }
    ]
  },
  baseUiSolid,
  {
    name: "trilium-ckeditor5",
    checkout: "trilium",
    cwd: "packages/ckeditor5",
    config: "vitest.package.config.ts",
    // The package's only project is its Chromium browser project.
    chromiumArgs: [],
    // At native-dom 24547c2, each checked against Chromium 159, which passes all 3,337 tests.
    knownFailures: [
      {
        tests: [
          "TableStickyHeader > keeps the header rows in view and measures them again when they change",
          "TableTouchSelection > overlay > hides the cells under the stuck header rows, unless the selection includes them",
          "applyStickyTableHeaders > hides the rows under the header rows behind the content background while they stick",
          "applyStickyTableHeaders > keeps the header rows at the top of the scrolled area until the table ends",
          "applyStickyTableHeaders > keeps the header rows of a table that scrolls sideways in view",
          "applyStickyTableHeaders > leaves the header rows in place while `sticky-table-headers-disabled` is set",
          "applyStickyTableHeaders > measures the header rows again when the table grows while they stick",
          "applyStickyTableHeaders > moves the header rows by device pixels where scroll offsets are rounded",
          "applyStickyTableHeaders > sticks below the scroll padding of the scrolled area"
        ],
        reason:
          "native-dom gap (style/CSS): view-timeline isn't supported (CSS.supports('view-timeline-name: --a') is false), so Trilium's sticky table header styles under @supports (view-timeline-name: ...) never apply: no stick translate, background or borders. (native-dom t842)"
      },
      {
        tests: [
          "HiddenBlocks while dragging > drags a collapsed section whole with the handle, which stays collapsed",
          "HiddenBlocks while dragging > drags the section of a heading selected whole, without the handle",
          "HiddenBlocks while dragging > drops a block below a collapsed heading after its section, which expands",
          "HiddenBlocks while dragging > drops a collapsed section below a collapsed heading after its section",
          "MainFormView > with the preview enabled > shares the height of a resized form evenly between its two fields",
          "getBalloonPositionData > opens the form above the equation only when it does not fit below"
        ],
        reason:
          "native-dom gap (layout): A viewBox-only inline <svg> without width/height takes the available width (or 300px) in shrink-to-fit and flex layout instead of its Chromium size, so CKEditor's drag handle covers the drop point (414x422 vs 96x104) and the math form's icons make it 532px tall instead of 350px. (native-dom t881)"
      },
      {
        tests: [
          "InlineWidgetCaret > Up and Down > moves down from the start of a widget over its middle line to its end",
          "InlineWidgetCaret > Up and Down > moves down to the edge between two widgets",
          "InlineWidgetCaret > Up and Down > moves up from the text after a widget over its middle line to its start",
          "InlineWidgetCaret > real key presses > enters a wrapped widget on its last line, and leaves it from its first",
          "InlineWidgetCaret > real key presses > goes on from the edge between two widgets to the line after it",
          "InlineWidgetCaret > real key presses > moves over the middle line of a widget, and on from the line after it"
        ],
        reason:
          "native-dom gap (layout): Zero-width characters get a full advance in monospace text (CKEditor's inline filler of 7 x U+2060 is 67.22px wide vs 0), so the inline widget starts mid-line and wraps over a different number of lines. (native-dom t881)"
      },
      {
        tests: [
          "applyTableScroll > fades the edges that a scrolling table continues past",
          "applyTableScroll > keeps the caption above the table and in view while the table scrolls",
          "applyTableScroll > scrolls a table wider than the content",
          "applyTableScroll > sizes tables by the reference width where one is set",
          "aside styles > sets a scrollable table of the read-only view in the width beside a wrapped aside"
        ],
        reason:
          "native-dom gap (style/CSS): max-width: stretch passes CSS.supports() but is resolved as no limit, so a figure with a 150% or --table-width width stays 900px/1200px wide instead of being capped at the container's width. (native-dom t837)"
      },
      {
        tests: [
          "CollapsibleHeadingsUI > takes a press right after the text with the plain heading style",
          "CollapsibleListItems > fills the arrow into a circle while the pointer is on it",
          "CollapsibleListItems > toggles a to-do list item when its gutter arrow is clicked",
          "CollapsibleListItems > toggles when the rendered arrow is clicked at its real on-screen position",
          "isOnHeadingArrow > finds the arrow right after the text with the heading styles without an underline"
        ],
        reason:
          "native-dom gap (layout): ::before and ::after generate no layout boxes, so elementFromPoint at a rendered gutter/heading arrow misses its element and getComputedStyle(el, '::after').left stays 'auto' instead of the used value. (native-dom t842)"
      },
      {
        tests: [
          "multicolumn layout styles > borders the widget and darkens alternate rows on the dark theme only on mobile",
          "multicolumn layout styles > keeps its width in a table cell beside long text",
          "multicolumn layout styles > stacks a nested layout by its own width",
          "multicolumn layout styles > stacks the columns below 500px, alternating backgrounds only in the editor"
        ],
        reason:
          "native-dom gap (style/CSS): Stylo's Servo build drops the container property and @container, so container queries never match (columns don't stack below 500px, mobile corners stay square) and inline-size containment with contain-intrinsic-inline-size doesn't size the layout in a table cell. (native-dom t837)"
      },
      {
        tests: [
          "a table whose width depends on its content > scrolls at the width of its content until the content fits",
          "aside styles > sets a heading, a code block and a table in the width beside a wrapped aside"
        ],
        reason:
          "native-dom gap (layout): width: max-content and width: stretch on a display: table box are ignored and the box is sized shrink-to-fit within the available width (max-content table 400px vs Chromium 2226px; a stretch table 25px wide and centered vs 300px). (found while adding the project, reproduced against Chromium 159)"
      },
      {
        tests: [
          "ResizableWidgets > shows grips on the edges too on a touch screen",
          "tables.css > fills the width of the content unless resized, on screen and in print"
        ],
        reason:
          "needs a real browser: The test calls cdp().send() with an Emulation method (setEmulatedMedia or setTouchEmulationEnabled), which native-dom's browser mode documents as needing a real browser and rejects with NeedsBrowserError. (native-dom t837)"
      },
      {
        tests: [
          "aside styles > floats a wrapped aside at the side, 22em wide unless resized, with a gap to the text"
        ],
        reason:
          "native-dom gap (layout): Line boxes don't shorten beside floats: text after a float starts at x=0 under it instead of beside it (span left 0 vs 163). (native-dom t837)"
      },
      {
        tests: [
          "aside styles > moves a heading below a wrapped aside that leaves no room for its longest word"
        ],
        reason:
          "native-dom gap (layout): A block formatting context (display: flow-root) whose min-width: min-content doesn't fit beside a float is squeezed into the space beside it instead of being moved below the float. (found while adding the project, reproduced against Chromium 159)"
      },
      {
        tests: ["showAnchor > scrolls the root of a page that has no scrolling element"],
        reason:
          "native-dom gap (missing API): document.scrollingElement ignores quirks mode and returns <html>, where Chromium returns null when html and body both clip their overflow (or body otherwise). (native-dom t837)"
      },
      {
        tests: [
          "dragging text out of the editor (#8280) > moves the text into a text box outside the editor"
        ],
        reason:
          "native-dom gap (events/input): userEvent.dragAndDrop from selected text in a non-draggable element fires no drag events (native-dom's drag.ts drags only draggable elements), so the selection is not dragged and dropped into the text box. (native-dom t842)"
      },
      {
        tests: [
          "MainFormView > with the preview enabled > grows the math field to fit a tall formula"
        ],
        reason:
          "native-dom gap (layout): min-height: min-content on a flex item is ignored, so the MathLive field doesn't grow to fit a tall formula (60px vs more than 80px). (native-dom t881)"
      },
      {
        tests: [
          "MathInputView > anchors the tooltips of the toggles to them, out of the scrolling field"
        ],
        reason:
          "native-dom gap (style/CSS): CSS anchor positioning (anchor-name, position-area) isn't supported, so MathLive's tooltip rules under @supports (position-area: top) don't apply (position absolute and positionArea '' vs fixed and top). (native-dom t837)"
      },
      {
        tests: ["MathInputView > lets a theme draw the menu headings"],
        reason:
          "native-dom gap (style/CSS): The resolved border-* shorthand leaves out a none style ('0px rgb(33, 33, 33)' vs Chromium '0px none rgb(33, 33, 33)'); fixed on wip/perf-2-t892 but not landed. (native-dom t881)"
      },
      {
        tests: [
          "TableTouchSelection > dragging > selects up to the cells at the edge when the handle leaves the table"
        ],
        reason:
          "native-dom gap (layout): Collapsed table borders are approximated: edge cells end a whole border inside the table instead of half (td right 199 vs 199.5 in a 200px table), so elementsFromPoint 1px inside the table's bottom-right corner hits the table instead of the last cell. (found while adding the project, reproduced against Chromium 159)"
      },
      {
        tests: [
          "TableTouchSelection > overlay > fades in each time it shows, unless motion is reduced"
        ],
        reason:
          "needs a real browser: The test needs cdp().send('Emulation.setEmulatedMedia') at line 132 (NeedsBrowserError); before that it fails at line 130 because a finished CSS animation doesn't restart when its element is shown again after display: none (style/animations, fixed on wip/perf-2-t892 but not landed). (native-dom t881)"
      },
      {
        tests: ["TriliumVim > loads the modules of Vim mode only once it is turned on"],
        reason:
          "native-dom gap (missing API): performance.getEntriesByType('resource') has no entries for modules the browser-mode loader fetches, so the test can't see the vim modules load. (native-dom t837)"
      },
      {
        tests: [
          "scrollable bar > stops a hold at the edge or a canceled pointer, and holds the main button"
        ],
        reason:
          "flaky on native-dom: animation frames come faster than in Chromium, so the hold reaches the edge a frame early (expected 171 to be 172); failed in 2 of 3 runs (native-dom t698, t851)",
        modes: ["native-dom"],
        runInPlace: true
      }
    ]
  }
];

export interface BrowserRun extends Partial<PeakMemory> {
  project: string;
  mode: Mode;
  pool?: string;
  index: number;
  exitCode: number | null;
  wallMs: number;
  /** --shard's "i/n": the run covers only that part of the project's files. */
  shard?: string;
  tests?: TestCounts;
  /** The unexpected failing tests' "file > test" names, as Vitest's FAIL lines give them. */
  failedTests?: string[];
  /** Known failures that ran in place and failed in a mode that accepts them. */
  acceptedFailures?: string[];
  /** Whether Vitest reported unhandled errors; absent in reports from before it was recorded. */
  unhandledErrors?: boolean;
  /** Each unhandled error's class and test file, as realworld runs record them. */
  unhandledErrorOrigins?: string[];
  /** How many tests and hooks timed out, when any did. */
  timeouts?: number;
  workload?: ReturnType<typeof parseWorkload>;
  /** Chromium's version for chromium runs, from the project's Playwright. */
  domVersion?: string;
  outputFile?: string;
}

const options = parseArguments(process.argv.slice(2));
const pool = options.env.ND_COMPARE_POOL;
const repos = readRealworldRepos();
const binding = options.modes.includes("native-dom") ? checkBinding() : undefined;
const excludedFiles = (project: BrowserProject) => [
  ...(project.excludedFiles ?? []),
  ...(pool ? (project.benchmarkExcludedFiles ?? []) : [])
];
// The known failures skipped by name in every mode.
const knownFailureNames = (project: BrowserProject) =>
  (project.knownFailures ?? []).flatMap((group) => (group.runInPlace ? [] : group.tests));
// The known failures that run in place and whose failure is accepted in this mode.
const acceptedInMode = (project: BrowserProject, mode: Mode) =>
  (project.knownFailures ?? []).flatMap((group) =>
    group.runInPlace && (!group.modes || group.modes.includes(mode))
      ? group.tests.map((test) => ({ test, runInPlace: true }))
      : []
  );

/**
 * --testNamePattern that skips the project's known failures in every mode, or nothing.
 * Vitest 5 matches it against the describe blocks and test title joined by " > ", as the
 * names are written, so only regular-expression characters need escaping.
 */
function knownFailureArgs(names: string[]): string[] {
  if (names.length === 0) return [];
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return ["--testNamePattern", `^(?!(?:${escaped.join("|")})$)`];
}

const runs: BrowserRun[] = [];
const checkouts: Record<string, ReturnType<typeof suiteCheckout>> = {};
const exclusions: Record<
  string,
  { excludedFiles: number; nativeDom: number; runInPlace?: number }
> = {};

for (const project of options.projects) {
  const cwd = join(realworldRoot, project.checkout, project.cwd);
  if (!existsSync(cwd)) {
    console.warn(
      `skip ${project.name}: missing ${cwd}; set it up with \`pnpm bench:real:setup ${project.checkout}\``
    );
    continue;
  }
  const checkout = suiteCheckout(cwd, repos);
  checkouts[project.name] = checkout;
  if (checkout && !checkout.pinned) {
    console.warn(
      `${project.name}: ${checkout.dir} is at ${checkout.commit ?? "an unknown commit"}, not its pin`
    );
  }
  console.log(`\n${project.name} [${options.modes.join(", ")}]`);
  const configs = join(projectRoot, "benchmarks", "browser-mode-configs", project.name);
  for (const file of readdirSync(configs)) {
    copyFileSync(join(configs, file), join(cwd, dirname(project.config), file));
  }
  for (const file of excludedFiles(project)) {
    console.log(`  excluded in every mode: ${file.glob} (${file.reason})`);
  }
  for (const group of project.knownFailures ?? []) {
    const where = group.runInPlace
      ? `run in place, failure accepted on ${group.modes?.join(", ") ?? "every mode"}`
      : "skipped in every mode";
    for (const test of group.tests) console.log(`  ${where}: ${test} (${group.reason})`);
  }
  const inPlace = (project.knownFailures ?? []).flatMap((group) =>
    group.runInPlace ? group.tests : []
  );
  exclusions[project.name] = {
    excludedFiles: excludedFiles(project).length,
    nativeDom: knownFailureNames(project).length,
    ...(inPlace.length ? { runInPlace: inPlace.length } : {})
  };
  const browserPackage = options.modes.includes("native-dom")
    ? join(
        linkNativeDomForSuite(`browser-${pool === "realm" ? "realm-" : ""}${project.name}`, cwd, [
          "vitest",
          "@vitest/browser-playwright",
          "@vitest/browser"
        ]),
        "@native-dom",
        "vitest",
        "dist",
        "browser",
        "index.js"
      )
    : undefined;
  for (let index = 1; index <= options.runs; index++) {
    for (const mode of options.modes) {
      const run = runProject(project, cwd, mode, index, browserPackage);
      runs.push(run);
      const counts = run.tests
        ? `${run.tests.passed}/${run.tests.total} passed, ${run.tests.failed} failed, ${run.tests.skipped} skipped`
        : "no test summary";
      const memory = run.peakPssMB === undefined ? "" : ` peakPss=${run.peakPssMB}MB`;
      console.log(
        `  [${mode}] run ${index}: exit=${run.exitCode ?? "signal"} ${counts} wall=${(run.wallMs / 1000).toFixed(1)}s${memory}${run.outputFile ? ` log=${run.outputFile}` : ""}`
      );
    }
  }
}

if (options.json) {
  const report = JSON.stringify(
    {
      nativeBinding: binding,
      checkouts,
      exclusions,
      threadEnv: threadEnv(options.env),
      pssIntervalMs: options.memory ? pssIntervalMs : undefined,
      ...(options.shard ? { shard: options.shard } : {}),
      runs
    },
    null,
    2
  );
  if (options.jsonFile) {
    writeFileSync(options.jsonFile, `${report}\n`);
    console.log(`JSON report written to ${options.jsonFile}`);
  } else {
    console.log(report);
  }
}
if (runs.some((run) => !run.tests)) {
  console.error("Some runs printed no test summary; see their logs.");
  process.exitCode = 1;
}

function runProject(
  project: BrowserProject,
  cwd: string,
  mode: Mode,
  index: number,
  browserPackage: string | undefined
): BrowserRun {
  const vitest = findPackage(cwd, "vitest");
  if (!vitest) {
    throw new Error(`Could not find vitest from ${cwd}`);
  }
  const chromiumConfig = pool && mode === "chromium" ? project.chromiumBenchmarkConfig : undefined;
  const excludes = excludedFiles(project).map((file) => file.glob);
  let args = [
    join(vitest, "vitest.mjs"),
    "run",
    ...(mode === "chromium" ? project.chromiumArgs : ["--config", project.config]),
    ...(chromiumConfig
      ? ["--config", chromiumConfig]
      : excludes.flatMap((glob) => ["--exclude", glob])),
    ...knownFailureArgs(knownFailureNames(project)),
    ...[shardArgument(options.shard)].filter((arg) => arg !== undefined)
  ];
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...project.env,
    ...options.env
  };
  if (chromiumConfig) env.ND_BENCHMARK_EXCLUDES = JSON.stringify(excludes);
  if (pool) {
    args.push(
      "--no-cache",
      "--reporter=default",
      `--reporter=${join(projectRoot, "src", "benchmark-reporter.mjs")}`
    );
    if (mode === "chromium")
      args.push(
        `--fsModuleCachePath=${join(nativeDomInstallRoot, "fs-cache", `chromium-${project.name}`)}`
      );
  }
  if (mode === "native-dom") {
    env.ND_BROWSER_PACKAGE = browserPackage;
    // One module cache per install: Vitest 5's shared default mixes install copies.
    env.ND_FS_CACHE = join(
      nativeDomInstallRoot,
      "fs-cache",
      pool === "realm" ? `realm-${project.name}` : project.name
    );
    if (pool === "realm") args = realmArgs(cwd, args, browserPackage!);
    if (pool === "threads") args.push("--pool=threads");
  } else if (options.playwrightBrowsers) {
    env.PLAYWRIGHT_BROWSERS_PATH = linkPlaywrightBrowsers(cwd, options.playwrightBrowsers);
  }
  const stopSampler = options.memory ? startPeakMemorySampler() : undefined;
  const start = performance.now();
  const result = spawnSync(process.execPath, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: options.timeoutMinutes * 60_000,
    maxBuffer: 256 * 1024 * 1024
  });
  const wallMs = performance.now() - start;
  const peakMemory = stopSampler?.();
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const directory = join(projectRoot, "tmp", "browser-mode");
  mkdirSync(directory, { recursive: true });
  const outputFile = join(
    directory,
    `${project.name}-${mode}-${pool ? `${pool}-` : ""}${index}.log`
  );
  writeFileSync(outputFile, output);
  const failures = splitFailedTests(failedVitestTests(output), acceptedInMode(project, mode));
  // A run that failed only in accepted known failures passes; unhandled errors still fail it.
  const exitCode =
    result.status !== 0 &&
    failures.unexpected.length === 0 &&
    failures.accepted.length > 0 &&
    !hasUnhandledErrors(output)
      ? 0
      : result.status;
  if (failures.accepted.length)
    console.log(`  accepted known failures: ${failures.accepted.join(", ")}`);
  return {
    project: project.name,
    mode,
    pool: mode === "native-dom" ? pool : undefined,
    index,
    exitCode,
    wallMs,
    ...peakMemory,
    ...(options.shard ? { shard: `${options.shard.index}/${options.shard.count}` } : {}),
    tests: parseTestCounts(output),
    failedTests: failures.unexpected,
    ...(failures.accepted.length ? { acceptedFailures: failures.accepted } : {}),
    // What benchmark-failures.ts needs to tell a few flaky failures from a run that can't
    // stand for the project's time.
    unhandledErrors: hasUnhandledErrors(output),
    ...(unhandledErrorOrigins(output).length
      ? { unhandledErrorOrigins: unhandledErrorOrigins(output) }
      : {}),
    ...(countTimeouts(output) > 0 ? { timeouts: countTimeouts(output) } : {}),
    workload: parseWorkload(output),
    ...(mode === "chromium" ? { domVersion: chromiumVersion(cwd) } : {}),
    outputFile
  };
}

function playwrightCore(cwd: string) {
  return (
    findPackage(cwd, "playwright-core") ??
    [findPackage(cwd, "playwright"), findPackage(cwd, "@vitest/browser-playwright")]
      .filter((directory): directory is string => directory !== undefined)
      .map((directory) => findPackage(directory, "playwright-core"))
      .find(Boolean)
  );
}

// The headless shell's version that the project's Playwright pins.
function chromiumVersion(cwd: string): string | undefined {
  const core = playwrightCore(cwd);
  if (!core) return undefined;
  try {
    const { browsers } = JSON.parse(readFileSync(join(core, "browsers.json"), "utf8")) as {
      browsers: { name: string; browserVersion?: string }[];
    };
    return browsers.find((entry) => entry.name === "chromium-headless-shell")?.browserVersion;
  } catch {
    return undefined;
  }
}

// Each project's Playwright expects its own chromium-headless-shell revision.
// Links every revision the projects expect to the newest headless shell in
// the given directory, such as a container's preinstalled /opt/pw-browsers.
function linkPlaywrightBrowsers(cwd: string, source: string): string {
  const shells = readdirSync(source)
    .filter((name) => name.startsWith("chromium_headless_shell-"))
    .sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1]));
  const shell = shells.at(-1);
  if (!shell) {
    throw new Error(`No chromium_headless_shell-* in ${source}`);
  }
  const core = playwrightCore(cwd);
  if (!core) {
    throw new Error(`Could not find playwright-core from ${cwd}`);
  }
  const { browsers } = JSON.parse(readFileSync(join(core, "browsers.json"), "utf8")) as {
    browsers: { name: string; revision: string }[];
  };
  const target = join(realworldRoot, ".playwright-browsers");
  mkdirSync(target, { recursive: true });
  for (const browser of browsers.filter((entry) => entry.name === "chromium-headless-shell")) {
    const link = join(target, `chromium_headless_shell-${browser.revision}`);
    rmSync(link, { force: true });
    symlinkSync(join(source, shell), link);
  }
  return target;
}

// The real-world harness's install and binding checks (stale install, stale binding,
// debug build), and a layout feature, which browser mode needs.
function checkBinding(): NativeBinding {
  const binding = checkNativeBinding(options.allowDebugBinding);
  if (!binding.features.includes("layout")) {
    console.error(
      `${binding.path} has no layout feature; browser mode needs one: pnpm --filter @native-dom/native-core build:native, then reinstall`
    );
    process.exit(1);
  }
  return binding;
}

function parseArguments(args: string[]) {
  let selected = projects;
  let modes: Mode[] = ["native-dom"];
  let runs = 1;
  let json = false;
  let jsonFile: string | undefined;
  let shard: Shard | undefined;
  let allowDebugBinding = false;
  let playwrightBrowsers: string | undefined;
  let timeoutMinutes = 40;
  let memory = false;
  const env: Record<string, string> = {};
  for (const arg of args) {
    if (arg === "--") {
      continue;
    }
    const [name, value] = splitOption(arg);
    if (name === "--project") {
      const names = value.split(",");
      const unknown = names.filter((entry) => !projects.some((project) => project.name === entry));
      if (unknown.length > 0) {
        throw new Error(
          `Unknown project(s) ${unknown.join(", ")}; known: ${projects.map((project) => project.name).join(", ")}`
        );
      }
      selected = projects.filter((project) => names.includes(project.name));
    } else if (name === "--mode") {
      modes = value.split(",") as Mode[];
      if (modes.some((mode) => mode !== "native-dom" && mode !== "chromium")) {
        throw new Error(`--mode takes native-dom and chromium, not ${value}`);
      }
    } else if (name === "--env") {
      const [key, setting] = parseEnv(value);
      env[key] = setting;
    } else if (arg === "--memory") {
      memory = true;
    } else if (name === "--runs") {
      runs = Number(value);
    } else if (name === "--timeout-minutes") {
      timeoutMinutes = Number(value);
    } else if (name === "--json") {
      json = true;
      // pnpm runs the script in packages/bench; resolve against the caller's directory.
      jsonFile = value ? resolve(process.env.INIT_CWD ?? process.cwd(), value) : undefined;
    } else if (name === "--shard") {
      shard = parseShard(value);
    } else if (name === "--allow-debug-binding") {
      allowDebugBinding = true;
    } else if (name === "--playwright-browsers") {
      playwrightBrowsers = value;
    } else {
      throw new Error(`Unknown option ${arg}`);
    }
  }
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error("--runs takes a positive integer");
  }
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) {
    throw new Error("--timeout-minutes takes a positive number");
  }
  return {
    projects: selected,
    modes,
    runs,
    json,
    jsonFile,
    shard,
    allowDebugBinding,
    playwrightBrowsers,
    env,
    memory,
    timeoutMinutes
  };
}

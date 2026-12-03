import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import {
  analyzeOwnCost,
  isJestPackage,
  type OwnCostProfile,
  packageClosure
} from "./realworld-own-cost.js";
import {
  bindingDiffersFrom,
  findPackage,
  happyDomJestEnvironment,
  happyDomJestModules,
  happyDomJestSuiteModules,
  inspectInstalledBinding,
  isDebugBinding,
  installedRuntime,
  linkHappyDomJestForSuite,
  linkNativeDomForSuite,
  nativeDomInstallRoot,
  nativeDomJestEnvironment,
  nativeDomVitestEnvironment,
  projectRoot,
  readInstallSource,
  realworldRoot,
  staleInstalledFiles,
  suiteInstallPath
} from "./realworld-native-dom.js";
import { parseTestCounts, type TestCounts } from "./realworld-output.js";
import { readRealworldRepos, suiteCheckout } from "./realworld-repos.js";

type Ecosystem = "react" | "vue" | "solid" | "svelte" | "lit" | "non-ui";
// "apps" suites are large open-source applications rather than libraries. They
// run only when named with --suite or selected with --apps, so --extended and
// --ecosystem select the same suites as before.
type SuiteTier = "default" | "extended" | "apps";
type DomEnvironment = "native-dom" | "happy-dom" | "jsdom" | "turbo-dom";

// The environments --compare runs. turbo-dom, a third-party DOM, runs only when
// --dom names it, from the package directory in NATIVE_DOM_REALWORLD_TURBO_DOM;
// the workspace does not install it.
const domEnvironments: DomEnvironment[] = ["native-dom", "happy-dom", "jsdom"];
const allDomEnvironments: DomEnvironment[] = [...domEnvironments, "turbo-dom"];

interface Suite {
  name: string;
  ecosystem: Ecosystem;
  tier: SuiteTier;
  cwd: string;
  commands: Partial<Record<DomEnvironment, string[]>>;
  env?: Partial<Record<DomEnvironment, Record<string, string>>>;
  /**
   * Tests that fail in at least one environment for a known reason. They are
   * skipped in every environment of a run, so all environments run the same
   * workload, and are matched by full name, so new failures elsewhere still
   * stop the run. An entry with `doms` is skipped only in runs that include
   * one of those environments; see appliesToRun.
   */
  knownFailures?: KnownFailure[];
  /**
   * Test files left out of every environment, such as files that pin their
   * own environment in a docblock and would run it under every label. `doms`
   * scopes an entry as it does a known failure.
   */
  excludedFiles?: ExcludedFile[];
  /** Set for suites that never load a DOM, so native-dom runs set up nothing. */
  withoutDom?: boolean;
  /**
   * The suite's test runner; Vitest when unset. Jest suites run through
   * @native-dom/jest-environment and report no Vitest phases or setup profiles.
   */
  runner?: "vitest" | "jest";
  /**
   * Run happy-dom runs on Vitest's built-in happy-dom environment with the
   * suite's own happy-dom, for suites whose settings the harness's happy-dom
   * does not know.
   */
  ownHappyDom?: boolean;
  description: string;
}

interface ExcludedFile {
  glob: string;
  reason: string;
  doms?: DomEnvironment[];
}

interface KnownFailure {
  /** Full Vitest test name: describe blocks and test title joined by " > ". */
  test: string;
  reason: string;
  /**
   * The environments the test fails in, such as ["happy-dom"]. The entry is
   * skipped only in runs that include one of them, so a native-dom run still
   * runs tests that only happy-dom fails. Unset for failures in native-dom.
   */
  doms?: DomEnvironment[];
  /**
   * Binding features, such as "layout", that the failure needs. It applies
   * only when the native-dom binding was built with all of them, so tests
   * that fail only with real layout still run on the default binding.
   */
  bindingFeatures?: string[];
  /**
   * Binding features, such as "layout", whose absence the failure needs. It
   * applies only when the run lacks at least one of them, so tests that fail
   * only without layout still run when the run lays windows out.
   */
  withoutBindingFeatures?: string[];
  /**
   * Run the test instead of skipping it, and accept its failure. For tests
   * whose failure depends on what ran before them in the file, where skipping
   * one only moves the failure to the next test.
   */
  runInPlace?: boolean;
  /**
   * Treat `test` as a regular expression that must match the whole name, for
   * suites whose shared tests fail under every component; listing each name
   * would exceed the command-line length limit.
   */
  pattern?: boolean;
}

// Tests calibrated to jsdom's zero geometry that fail once the binding lays the
// page out. Chromium gives the same values as native-dom's layout.
function realLayoutFailures(tests: string[]): KnownFailure[] {
  return tests.map((test) => ({
    test,
    reason: "assumes jsdom's zero geometry; real layout matches Chromium",
    bindingFeatures: ["layout"]
  }));
}

// Tests calibrated to jsdom's 0×0 viewport. native-dom sizes the root element's
// client area to the viewport, as Chromium does, for every binding.
function jsdomViewportFailures(tests: string[]): KnownFailure[] {
  return tests.map((test) => ({
    test,
    reason: "passes only with jsdom's 0×0 viewport (documentElement.clientWidth/Height 0)"
  }));
}

interface NativeBinding {
  path: string;
  bytes: number;
  profile: "release" | "debug";
  /** Optional Cargo features of the build; see inspectInstalledBinding. */
  features: string[];
  /** The native-dom commit the install came from, and whether its tree was dirty. */
  commit?: string;
  dirty?: boolean;
  /** The checkout or tarball directory it was installed from. */
  source?: string;
}

interface RunResult {
  suite: string;
  dom: DomEnvironment;
  index: number;
  exitCode: number | null;
  wallMs: number;
  /** The runner's test counts, when it printed them. */
  tests?: TestCounts;
  durationMs?: number;
  transformMs?: number;
  setupMs?: number;
  importMs?: number;
  testsMs?: number;
  environmentMs?: number;
  nativeDomSetupCount?: number;
  nativeDomSetupMs?: number;
  nativeDomPopulateGlobalMs?: number;
  nativeDomCreateWindowMs?: number;
  nativeDomHostCompatMs?: number;
  runtimeProfileCount?: number;
  runtimeNativeCalls?: Record<string, number>;
  runtimeOperations?: Record<string, number>;
  runtimeWrappersCreated?: number;
  runtimeWrapperCacheHits?: number;
  runtimeWrapperDocumentHits?: number;
  runtimeWrapperKinds?: Record<string, number>;
  environmentError?: string;
  outputTail: string;
  /**
   * Every failing test Vitest's summary names, as "file > test" lines. The tail
   * alone can hide them: long snapshot diffs push earlier failures out of it.
   */
  failedTests: string[];
  /** The whole output of a failing run, under tmp/realworld. */
  outputFile?: string;
}

/** One CPU-profiled run of an --own-cost pass. */
interface OwnCostRun extends OwnCostProfile {
  suite: string;
  dom: DomEnvironment;
  index: number;
  wallMs: number;
  environmentMs?: number;
  /** Tests that failed only under the profiler; the timed runs passed them. */
  failedTests?: string[];
}

/** A suite's own cost under one DOM, from the timed and the profiled runs. */
interface OwnCostSummary {
  /** Median summed environment setup time of the timed runs. */
  environmentMs: number;
  /** Median DOM-library CPU time of the profiled runs, outside environment setup. */
  domCpuMs: number;
  /** Median of the profiled runs' domSelfCpuMs. */
  domSelfCpuMs: number;
  /** Median worker on-CPU time of the profiled runs. */
  workerCpuMs: number;
  profiledRuns: number;
  /** environmentMs + domCpuMs. */
  ownCostMs: number;
}

interface NativeDomVitestProfile {
  phase?: string;
  totalMs?: number;
  createWindowMs?: number;
  captureHostCompatMs?: number;
  installHostCompatMs?: number;
  populateGlobalMs?: number;
}

interface RuntimeProfile {
  enabled?: boolean;
  nativeCalls?: Record<string, number>;
  operations?: Record<string, number>;
  wrappers?: {
    created?: number;
    cacheHits?: number;
    documentHits?: number;
    byKind?: Record<string, number>;
  };
}

interface Summary {
  count: number;
  median: number;
  p95: number;
  min: number;
  max: number;
}

const defaultRoot = realworldRoot;
const happyDomVitestEnvironment = join(
  projectRoot,
  "packages",
  "bench",
  "src",
  "happy-dom-vitest-environment.ts"
);
const realworldConfigs = join(projectRoot, "benchmarks", "realworld-configs");
const phaseReporter = join(projectRoot, "packages", "bench", "src", "realworld-phase-reporter.ts");
const cpuProfileExit = join(projectRoot, "packages", "bench", "src", "realworld-cpu-prof-exit.cjs");
const jestCpuProfile = join(projectRoot, "packages", "bench", "src", "realworld-jest-cpu-prof.cjs");

// Mantine test files left out of every environment, as path regexps under
// packages/; see the mantine suite's excludedFiles.
const mantineActFiles = [
  "@mantine/code-highlight/src/JsonViewer/JsonViewer\\.test\\.tsx",
  "@mantine/core/src/components/Autocomplete/Autocomplete\\.test\\.tsx",
  "@mantine/core/src/components/Cascader/Cascader\\.test\\.tsx",
  "@mantine/core/src/components/ColorInput/ColorInput\\.disabled\\.test\\.tsx",
  "@mantine/core/src/components/ColorInput/ColorInput\\.test\\.tsx",
  "@mantine/core/src/components/ComboboxPopover/ComboboxPopover\\.test\\.tsx",
  "@mantine/core/src/components/HoverCard/HoverCard\\.test\\.tsx",
  "@mantine/core/src/components/Mentions/Mentions\\.test\\.tsx",
  "@mantine/core/src/components/Menu/Menu\\.test\\.tsx",
  "@mantine/core/src/components/Menubar/Menubar\\.test\\.tsx",
  "@mantine/core/src/components/MultiSelect/MultiSelect\\.test\\.tsx",
  "@mantine/core/src/components/PhoneInput/PhoneInput\\.extension\\.test\\.tsx",
  "@mantine/core/src/components/PhoneInput/PhoneInput\\.test\\.tsx",
  "@mantine/core/src/components/Popover/Popover\\.test\\.tsx",
  "@mantine/core/src/components/Select/Select\\.test\\.tsx",
  "@mantine/core/src/components/TagsInput/TagsInput\\.test\\.tsx",
  "@mantine/core/src/components/Tooltip/Tooltip\\.test\\.tsx",
  "@mantine/core/src/components/TreeSelect/TreeSelect\\.test\\.tsx",
  "@mantine/dates/src/components/DateInput/DateInput\\.test\\.tsx",
  "@mantine/dates/src/components/DatePickerInput/DatePickerInput\\.disabled\\.test\\.tsx",
  "@mantine/dates/src/components/DatePickerInput/DatePickerInput\\.test\\.tsx",
  "@mantine/dates/src/components/DateTimePicker/DateTimePicker\\.test\\.tsx",
  "@mantine/dates/src/components/MonthPickerInput/MonthPickerInput\\.test\\.tsx",
  "@mantine/dates/src/components/PickerInputBase/PickerInputBase\\.test\\.tsx",
  "@mantine/dates/src/components/QuarterPickerInput/QuarterPickerInput\\.test\\.tsx",
  "@mantine/dates/src/components/WeekPickerInput/WeekPickerInput\\.test\\.tsx",
  "@mantine/dates/src/components/YearPickerInput/YearPickerInput\\.test\\.tsx",
  "@mantine/emoji/src/components/EmojiPickerInput/EmojiPickerInput\\.test\\.tsx",
  "@mantine/emoji/src/components/EmojiPickerPopover/EmojiPickerPopover\\.test\\.tsx",
  "@mantine/hooks/src/use-mask/use-mask\\.test\\.ts",
  "@mantine/schedule/src/components/MonthView/MonthView\\.test\\.tsx",
  "@mantine/schedule/src/components/MoreEvents/MoreEvents\\.test\\.tsx",
  "@mantine/schedule/src/components/ScheduleHeader/MonthYearSelect/MonthYearSelect\\.test\\.tsx",
  "@mantine/schedule/src/components/YearView/YearView\\.test\\.tsx"
];

// GitButler files whose imports reach emojibase-data's JSON through Node, which
// requires an import attribute, so they fail to load under every DOM.
const gitbutlerJsonImport =
  'loads emojibase-data/en/compact.json through Node without the "type: json" import attribute';

function mantineFiles(files: string[]): string {
  return `/packages/(?:${files.join("|")})$`;
}

const suites: Suite[] = [
  {
    name: "tanstack-react-query",
    ecosystem: "react",
    tier: "default",
    cwd: join(defaultRoot, "tanstack-query", "packages", "react-query"),
    description: "TanStack Query React adapter tests at 635aad6, overriding its default jsdom.",
    commands: realworldConfigCommands()
  },
  {
    name: "tanstack-solid-query",
    ecosystem: "solid",
    tier: "default",
    cwd: join(defaultRoot, "tanstack-query", "packages", "solid-query"),
    description: "TanStack Query Solid adapter tests at 635aad6, overriding its default jsdom.",
    commands: realworldConfigCommands()
  },
  {
    name: "nuxt-ui",
    ecosystem: "vue",
    tier: "default",
    cwd: join(defaultRoot, "nuxt-ui"),
    description: "Nuxt UI's vue test project at 657697d, overriding its default happy-dom.",
    commands: realworldConfigCommands(["native-dom", "happy-dom"])
  },
  {
    name: "tanstack-lit-query",
    ecosystem: "lit",
    tier: "extended",
    cwd: join(defaultRoot, "tanstack-query", "packages", "lit-query"),
    description: "Lit/custom-elements adapter tests, overriding jsdom to native-dom.",
    commands: {
      "native-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--environment",
        nativeDomVitestEnvironment,
        "--reporter=dot"
      ],
      "happy-dom": [
        "pnpm",
        "exec",
        "vitest",
        "run",
        "--environment",
        happyDomVitestEnvironment,
        "--reporter=dot"
      ]
    }
  },
  {
    name: "tldraw-editor",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "tldraw", "packages", "editor"),
    description: "tldraw editor package tests, overriding its default jsdom environment.",
    knownFailures: [
      {
        test: "a failed close flush after close logs the error without disrupting the current page",
        reason: "spies on window.alert, which happy-dom does not define",
        doms: ["happy-dom"]
      },
      {
        test: "a failed in-flight write after close logs the error without disrupting the current page",
        reason: "spies on window.alert, which happy-dom does not define",
        doms: ["happy-dom"]
      },
      {
        test: "closing with no queued changes cancels a failed-write retry",
        reason: "spies on window.alert, which happy-dom does not define",
        doms: ["happy-dom"]
      }
    ],
    commands: vitestCommands([])
  },
  {
    name: "tldraw-ui",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "tldraw", "packages", "tldraw"),
    description: "tldraw UI tests (src/test/ui), overriding its default jsdom environment.",
    knownFailures: [
      {
        test: "hides Paste in the main menu when the browser cannot read the clipboard",
        reason:
          "expects navigator.clipboard.read to be undefined, as in jsdom; native-dom defines it"
      },
      ...realLayoutFailures([
        "CommandPaletteShell > canvas click with selection before=false and after=true closes=false",
        "pastes at the point where the menu was opened, not where the item was chosen"
      ])
    ],
    excludedFiles: [
      "ContextMenu.test.tsx",
      "actionGate.test.tsx",
      "actionPredicates.test.ts",
      "menuGating.test.tsx"
    ].map((file) => ({
      glob: `src/test/ui/${file}`,
      reason:
        "fails to load on happy-dom: assigns navigator.clipboard, a getter-only attribute there as in Chromium (where the assignment throws too); native-dom lets it through (docs/migration.md, Assigning navigator properties)",
      doms: ["happy-dom" as const]
    })),
    commands: vitestCommands(["src/test/ui"])
  },
  {
    name: "element-plus",
    ecosystem: "vue",
    tier: "extended",
    cwd: join(defaultRoot, "element-plus"),
    description: "Element Plus component tests, overriding its default jsdom environment.",
    // native-dom failures at d97102f4; jsdom passes all of them.
    knownFailures: [
      ...jsdomViewportFailures([
        "Popconfirm.vue > should work with virtualTriggering and virtualRef",
        "Slider > placement"
      ]),
      ...realLayoutFailures(
        [
          "should emit end-reached when native scrolling reaches bottom",
          "should handle horizontal scroll correctly",
          "should not double-emit end-reached when browser clamps scrollTop below maxOffset (DPR mismatch)",
          "should render correct items to the dom"
        ].map((test) => `<fixed-size-list /> > ${test}`)
      ),
      ...["scrollTo method", "change event"].map((test) => ({
        test: `Anchor.vue > ${test}`,
        reason:
          "relies on jsdom changing the hash a task after a link click; Chromium changes it at once, so the next test's Anchor mounts on the hash the previous one clicked"
      })),
      {
        test: "avoid other test case affecting this test case > check strictly in single mode with first option",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue > value can be an empty string",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue > multiple mode",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue > check strictly in single mode",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue > check strictly in multiple mode",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue > no loaded nodes should not be checked",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue > no loaded nodes with checkStrictly should be selectable",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue - Virtual Scroll > Multiple Mode > virtual scroll multiple mode",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue - Virtual Scroll > Multiple Mode > virtual scroll multiple mode select all children",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue - Virtual Scroll > checkStrictly Mode > virtual scroll checkStrictly mode",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "CascaderPanel.vue - Virtual Scroll > checkStrictly Mode > virtual scroll checkStrictly multiple mode",
        reason: "checkbox and radio checked state or change events"
      },
      { test: "Checkbox > create", reason: "checkbox and radio checked state or change events" },
      {
        test: "Checkbox > disabled > The disabled state of a component has higher priority than that of a form",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > change event > checkbox with label attribute",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > change event > checkbox with label as slot content",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > change event > checkbox is wrapped in label",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > checkbox group",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > checkbox group renders from options",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > checkbox group renders from options with checkbox-button",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > checkbox group with dynamic modelValue",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > checkbox group without modelValue",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > checkbox group change",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > nested group",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > true false label > with label attribute",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > true false label > with label as slot content",
        reason: "checkbox and radio checked state or change events"
      },
      { test: "Checkbox > label", reason: "checkbox and radio checked state or change events" },
      {
        test: "Checkbox > value is object",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > value is object with initial values",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > should clear checked status when v-model is set to null",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Checkbox > should clear checked status when v-model is set to undefined",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "check-button > create",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "check-button > change event",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "check-button > button group change",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "check-button > button group props",
        reason: "inline style colors serialize differently"
      },
      {
        test: "check-button > button group min and max",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "check-button > button group exceed max",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "check-button > nested group",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "focus-trap utils > tryFocus > should be focus the disabled input element",
        reason: "focus() on a disabled input"
      },
      {
        test: "Image.vue > image preview close-on-press-escape",
        reason: "an Escape keydown reaches the handler twice"
      },
      {
        test: "<image-viewer /> > image preview close-on-press-escape",
        reason: "an Escape keydown reaches the handler twice"
      },
      { test: "Input.vue > rows", reason: "textarea rows reads back as a string" },
      {
        test: "InputNumber.vue > set modelValue undefined to form validate",
        reason: "an unset number input's value reads as an empty string"
      },
      {
        test: "Loading > the reactivity of element-loading-* attributes",
        reason: "element-loading-background is not applied as a style"
      },
      {
        test: "menu > background-color",
        reason: "CSS custom properties are missing from the computed style"
      },
      {
        test: "other > should not generate more when width is sufficient, issue 15868",
        reason: "the menu's overflow count depends on the tests before it; fails when run alone"
      },
      {
        test: "Popconfirm.vue > should close the Popconfirm when pressing Escape",
        reason: "Escape does not hide the popper with display: none"
      },
      {
        test: "Popover.vue > should modify popover's style with width",
        reason: "100vw resolves to a pixel width"
      },
      { test: "Radio > create", reason: "checkbox and radio checked state or change events" },
      { test: "Radio > change event", reason: "checkbox and radio checked state or change events" },
      { test: "Radio group > create", reason: "checkbox and radio checked state or change events" },
      {
        test: "Radio group > change event",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Radio group > renders el-radio-group using default option fields",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Radio group > renders el-radio-group with custom option fields",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Radio group > renders el-radio-group using default option fields with radio-button",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Radio group > renders el-radio-group with custom option fields and disabled using el-radio-button",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Radio Button > create",
        reason: "checkbox and radio checked state or change events"
      },
      { test: "Radio Button > custom color", reason: "inline style colors serialize differently" },
      {
        test: "Radio Button > change event",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Radio Button > form item accessibility integration > value is number change event need checked",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Segmented.vue > should fire the change event until it is equal to model-value",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "table column > column attributes > change column configuration",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Table.vue > attributes > maxHeight",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Table.vue > tree > render tree structural data",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Table.vue > tree > tree-props & update expandRowKeys",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Table.vue > change columns order when use v-for & key to render table",
        reason: "checkbox and radio checked state or change events"
      },
      { test: "Tour.vue > no target", reason: "100vw resolves to a pixel width" },
      {
        test: "Tree.vue > show checkbox",
        reason: "checkbox and radio checked state or change events"
      },
      { test: "Tree.vue > check", reason: "checkbox and radio checked state or change events" },
      {
        test: "Tree.vue > setCheckedNodes",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Tree.vue > check strictly",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Tree.vue > should correctly handle checkbox state when disabled nodes exist",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Tree.vue > should not block descendant updates when a disabled non-leaf node exists",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Tree.vue > should correctly handle checkbox state in lazy mode when disabled nodes exist",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Tree.vue > should correctly handle checkbox state under default-checked-keys when disabled nodes exist",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Tree.vue > lazy load with check-strictly should not auto-check children",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "TreeSelect.vue > disabled",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Virtual Tree > showCheckbox",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Virtual Tree > should correctly handle checkbox state when disabled nodes exist",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Virtual Tree > checkStrictly",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Virtual Tree > events > check",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "Virtual Tree > methods > setCheckedKeys",
        reason: "checkbox and radio checked state or change events"
      },
      {
        test: "<fixed-size-grid /> > scroll testing > should scrollToItem with correct alignment",
        reason: "grid scroll layout renders more cells"
      },
      { test: "virtual scrollbar > click track", reason: "MouseEvent.initMouseEvent is missing" },
      {
        test: "Watermark.vue > create",
        reason: "serialized markup differs from the jsdom snapshot"
      }
    ],
    excludedFiles: [
      {
        glob: "packages/components/select/__tests__/select.test.ts",
        reason: "pins happy-dom in a docblock, which overrides --environment"
      },
      {
        glob: "packages/components/autocomplete/__tests__/autocomplete.test.tsx",
        reason: "pins happy-dom in a docblock, which overrides --environment"
      },
      ...["avatar", "image"].map((name) => ({
        glob: `packages/components/${name}/__tests__/${name}.test.tsx`,
        reason:
          "fails on happy-dom in an afterAll hook: test-utils' mockImageEvent restores HTMLImageElement.prototype's own src descriptor, which happy-dom does not define",
        doms: ["happy-dom" as const]
      }))
    ],
    commands: vitestCommands([])
  },
  {
    name: "reka-ui-core",
    ecosystem: "vue",
    tier: "extended",
    cwd: join(defaultRoot, "reka-ui", "packages", "core"),
    description: "Reka UI core component tests, overriding its default jsdom environment.",
    // native-dom failures at 0f0dfe60; jsdom passes all of them.
    knownFailures: [
      ...jsdomViewportFailures(
        [
          "should keep the pointer position while closing",
          "should move to the pointer when right-clicked while opened programmatically",
          "should position relative to the trigger when opened programmatically",
          "should position relative to the trigger when reopened programmatically",
          "should reset pointer position when a controlled open request is rejected"
        ].map(
          (test) =>
            `given controlled ContextMenu > when open state is changed programmatically > ${test}`
        )
      ),
      ...jsdomViewportFailures([
        "given tooltip within TooltipProvider > should use the provider content values"
      ]),
      // Chromium fails both too (run in reka's browser config): when the focused toast is
      // removed, it fires blur and focusout first, which jsdom does not.
      ...[
        "given toasts whose close timers are paused > when the last toast closes while hovered > should not leave the next toast paused after Escape",
        "toastProvider pause options > should leave the next toast paused when the last toast closes while focused in a blurred window with false: true"
      ].map((test) => ({
        test,
        reason:
          "assumes removing the focused toast fires no blur or focusout, as in jsdom; Chromium fires both and fails the same way"
      })),
      ...[
        "should return focus to the trigger",
        "should leave focus alone when closeAutoFocus is only prevented",
        "should keep the focus the closeAutoFocus listener moved"
      ]
        .flatMap((test) => ["Escape", "v-model"].map((by) => `${test} on close by ${by}`))
        .map((test) => ({
          test: `given a MenubarContent with a closeAutoFocus listener > ${test}`,
          reason:
            "an earlier test's menu, never unmounted, takes focus in an animation frame before the next test empties the body: native-dom runs frames on the next task, Chromium about 16ms later, after the test; the removal's blur then reaches the stale menu"
        })),
      ...realLayoutFailures([
        "given stacked tooltips whose content covers another trigger > should not throw when elementsFromPoint is unavailable",
        "given a Tree with `loop` > when virtualized > should not wrap at the end of the rendered window",
        "useSize > sets initial size from offsetWidth/offsetHeight on mount"
      ]),
      {
        test: "given a virtualized Listbox on initial mount > with `loop` > should not wrap at the end of the rendered window",
        reason:
          "assumes focus() never scrolls, as in jsdom; End focuses the last rendered item, which scrolls the listbox as in Chromium, so the virtualizer renders the next items",
        bindingFeatures: ["layout"]
      },
      ...[
        "resize handle in a deactivated <KeepAlive> page > should leave the hit test while deactivated and rejoin it when activated",
        "resize handles in two documents > should leave a handle in another document out of hit testing"
      ].map((test) => ({
        test,
        reason:
          "moves the mouse to (0,0) and relies on jsdom's zero rects; real layout places the handle mid-viewport, as Chromium does",
        bindingFeatures: ["layout"]
      })),
      ...[
        "update:openComplete > emits true and then false when there is no animation to wait for",
        "update:openComplete > emits nothing when the root unmounts"
      ].map((test) => ({
        test,
        reason:
          "asserts after one nextTick, relying on jsdom lacking getAnimations; with it, reka waits a frame as in browsers"
      })),
      {
        test: "popups > popover: setOpen, and its fields are the page's",
        reason: "the popover's buttons depend on the tests before it; fails when run alone"
      },
      {
        test: "given a default AspectRatio > should render as snapshot",
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: "given an Avatar with fallback and a working image > should match after image loaded snapshot",
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: "given a Carousel with autoplay > advances on the interval",
        reason: "autoplay timers and page visibility behave differently"
      },
      {
        test: "given a Carousel with autoplay > rewinds after the last slide, or stops with stopOnLastSnap",
        reason: "autoplay timers and page visibility behave differently"
      },
      {
        test: "given a Carousel with autoplay > pauses while a finger is down on the track, and marks it paused",
        reason: "autoplay timers and page visibility behave differently"
      },
      {
        test: "given a Carousel with autoplay > pauses while a mouse hovers the carousel",
        reason: "autoplay timers and page visibility behave differently"
      },
      {
        test: "given a Carousel with autoplay > stops on interaction, unless stopOnInteraction is false",
        reason: "autoplay timers and page visibility behave differently"
      },
      {
        test: "given a Carousel with autoplay > keeps rotating when a controlled parent ignores a step",
        reason: "autoplay timers and page visibility behave differently"
      },
      {
        test: "given a Carousel with autoplay > starts paused in a hidden page",
        reason: "autoplay timers and page visibility behave differently"
      },
      {
        test: "isLayerExist > should recognize a nested layer from another realm as inside (#2949)",
        reason: "elements from another realm are not told apart"
      },
      {
        test: "given a Drawer with focus props > when the focus target belongs to another realm > focuses the given element on open",
        reason: "elements from another realm are not told apart"
      },
      {
        test: "given a FieldError > shows the native validation message by default when a constraint fails",
        reason: "validationMessage is empty for a failed constraint"
      },
      {
        test: "given a paused scope whose focused element is removed > should keep focus that was moved into a shadow root inside it before it resumed",
        reason: "shadow DOM focus or retargeting differs"
      },
      {
        test: "given a paused scope whose focused element is removed > should keep focus that was moved inside it before it resumed trapped there",
        reason: "shadow DOM focus or retargeting differs"
      },
      {
        test: "selectionSelector > answers as valueComparator does (by: undefined)",
        reason: "JSON serialization of a DOM value hits a circular structure"
      },
      {
        test: "selectionSelector > answers as valueComparator does (by: id)",
        reason: "JSON serialization of a DOM value hits a circular structure"
      },
      {
        test: "selectionSelector > answers as valueComparator does (by: name)",
        reason: "JSON serialization of a DOM value hits a circular structure"
      },
      {
        test: "selectionSelector > answers as valueComparator does (by: function)",
        reason: "JSON serialization of a DOM value hits a circular structure"
      },
      {
        test: "give default Popper > should render correctly and match snapshot",
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: "given a RadioGroup inside a closed shadow root > should select the item that arrow-key navigation focused",
        reason: "shadow DOM focus or retargeting differs"
      },
      {
        test: "given default ScrollArea > should render content, but not scrollbar",
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: "given default ScrollArea > on hover > should render scrollbar",
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: 'given prop:type="always" ScrollArea > should render content and scrollbar',
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: 'given prop:type="scroll" ScrollArea > should render content and scrollbar',
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: 'given prop:type="scroll" ScrollArea > on scroll > should render scrollbar',
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: "resize handle hover state next to an iframe (issue #2893) > should reset the handle to inactive when the pointer moves into an iframe",
        reason: "pointer events moving into an iframe"
      },
      {
        test: "resize handle hover state next to an iframe (issue #2893) > should ignore trailing mousemove events targeting the iframe",
        reason: "pointer events moving into an iframe"
      },
      {
        test: "ssr hydration > keeps the default output when ids do not diverge",
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: "given default Tree > should render snapshot",
        reason: "serialized markup differs from the jsdom snapshot"
      },
      {
        test: "act > waits for a parent that takes the value a moment later",
        reason: "a parent's delayed value update is not observed"
      },
      {
        test: "sixth review findings > 4: marks around a shadow host cover an app mounted in its shadow root",
        reason: "shadow DOM focus or retargeting differs"
      },
      {
        test: "isElement > accepts an element from another realm",
        reason: "elements from another realm are not told apart"
      }
    ],
    commands: vitestCommands([])
  },
  {
    name: "mui-material",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "mui", "packages", "mui-material"),
    description: "MUI's @mui/material tests at a26374c0, overriding its default jsdom.",
    // The package's test:unit script sets TZ=UTC.
    env: Object.fromEntries(domEnvironments.map((dom) => [dom, { TZ: "UTC" }])),
    commands: vitestCommands([])
  },
  {
    name: "lexical",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "lexical"),
    // The config leaves out packages/lexical-y, which pins jsdom in docblocks.
    description: "Lexical's unit project at b753a6ad, overriding its default jsdom.",
    excludedFiles: [
      {
        glob: "packages/lexical/src/nodes/__tests__/unit/LexicalElementNode.test.tsx",
        reason:
          "crashes happy-dom's worker: V8 fatal error (location_) != nullptr in WeakRef bookkeeping, Node 22",
        doms: ["happy-dom"]
      }
    ],
    commands: realworldConfigCommands()
  },
  {
    name: "vueuse",
    ecosystem: "vue",
    tier: "extended",
    cwd: join(defaultRoot, "vueuse"),
    description: "VueUse's unit project at 6680e578, overriding its default jsdom.",
    commands: realworldConfigCommands()
  },
  {
    name: "ariakit",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "ariakit"),
    // The config leaves out *.jsdom.test files, which pin jsdom in docblocks.
    // Its happy-dom settings need happy-dom 21, newer than the harness's.
    ownHappyDom: true,
    description:
      "Ariakit's dom, react and solid projects at 5ad09adb, overriding its default happy-dom.",
    // No jsdom command: 196 tests rely on happy-dom, the project's default.
    commands: realworldConfigCommands(["native-dom", "happy-dom"])
  },
  {
    name: "mantine",
    ecosystem: "react",
    tier: "extended",
    runner: "jest",
    cwd: join(defaultRoot, "mantine"),
    description: "Mantine's Jest tests at 49e2bcbf, overriding its default jsdom.",
    excludedFiles: [
      {
        glob: String.raw`schedule/src/.*(\.dst\.test|get-slot-label-date\.test)\.tsx?$`,
        reason: "pins a jsdom-based timezone environment in a docblock"
      },
      {
        glob: mantineFiles(mantineActFiles),
        reason:
          "logs act() warnings under native-dom, which Mantine's setup turns into failures of whichever test runs next: Floating UI and ScrollArea reposition against native-dom's 1024x768 viewport, as in Chromium, where jsdom's 0x0 viewport changes nothing"
      }
    ],
    commands: jestCommands([])
  },
  {
    name: "tanstack-query-core",
    ecosystem: "non-ui",
    tier: "extended",
    cwd: join(defaultRoot, "tanstack-query", "packages", "query-core"),
    description: "Framework-agnostic non-UI package tests, tracked as a control suite.",
    withoutDom: true,
    commands: {
      "native-dom": ["pnpm", "exec", "vitest", "run", "--reporter=dot"]
    }
  },
  // Applications, not libraries: see "Applications" in packages/bench/README.md.
  {
    name: "gitbutler",
    ecosystem: "svelte",
    tier: "apps",
    cwd: join(defaultRoot, "gitbutler", "apps", "desktop"),
    description:
      "GitButler's desktop app (Svelte 5) at 996a89a6, moved to Vitest 5, overriding its default jsdom.",
    commands: vitestCommands([]),
    // These files fail to load in every environment, so no DOM runs them.
    excludedFiles: [
      {
        glob: "src/components/branch/BranchHeaderContextMenu.svelte.test.ts",
        reason: gitbutlerJsonImport
      },
      { glob: "src/components/diff/MultiDiffView.svelte.test.ts", reason: gitbutlerJsonImport },
      { glob: "src/components/forge/BaseBranchSwitch.svelte.test.ts", reason: gitbutlerJsonImport },
      { glob: "src/components/forge/CIChecksBadge.svelte.test.ts", reason: gitbutlerJsonImport },
      {
        glob: "src/components/onboarding/ProjectSetupTarget.svelte.test.ts",
        reason: gitbutlerJsonImport
      },
      {
        glob: "src/components/projectSettings/CredentialCheck.test.ts",
        reason: gitbutlerJsonImport
      },
      {
        glob: "src/components/projectSettings/DetailsForm.svelte.test.ts",
        reason: gitbutlerJsonImport
      },
      {
        glob: "src/components/projectSettings/GitHubOrgRestrictionNotice.svelte.test.ts",
        reason: gitbutlerJsonImport
      },
      {
        glob: "src/components/settings/GithubIntegration.oauth.test.ts",
        reason: gitbutlerJsonImport
      },
      {
        glob: "src/components/upstream/IntegrateUpstreamModal.svelte.test.ts",
        reason: gitbutlerJsonImport
      },
      { glob: "src/lib/stacks/stack.test.ts", reason: gitbutlerJsonImport },
      { glob: "src/lib/upstream/types.test.ts", reason: gitbutlerJsonImport },
      { glob: "src/lib/upstream/upstreamIntegrationService.test.ts", reason: gitbutlerJsonImport },
      { glob: "src/routes/*/projectLayout.svelte.test.ts", reason: gitbutlerJsonImport },
      {
        glob: "src/components/shared/AppUpdater.test.ts",
        reason: "calls vi.mock outside the module's top level, which Vitest 5 rejects"
      }
    ]
  },
  {
    name: "directus",
    ecosystem: "vue",
    tier: "apps",
    cwd: join(defaultRoot, "directus", "app"),
    description:
      "Directus's app (Vue 3) at d1ce52c6, moved to Vitest 5, overriding its default happy-dom.",
    // Its tests are written against happy-dom 21, newer than the harness's.
    ownHappyDom: true,
    // Paths are from the repository root, the config's test.dir. Whole files whose
    // failing test is named "Mount component", a name 46 files share:
    // skipping it by name would skip it in all of them.
    excludedFiles: [
      {
        glob: "app/src/utils/get-root-path.test.ts",
        reason:
          "redefines window.location at the top level, which is non-configurable in Chromium 158 as in native-dom"
      },
      {
        glob: "app/src/components/v-pagination.test.ts",
        reason:
          'snapshot expects autofocus="false" on stubs; Vue sets HTMLElement.autofocus as a property, as in Chromium 158'
      },
      {
        glob: "app/src/displays/color/color.test.ts",
        reason:
          "snapshot keeps background-color: #FF0000, which CSSOM serializes as rgb(), as in Chromium 158"
      },
      {
        glob: "app/src/interfaces/input-rich-text-html/value-sync.test.ts",
        reason:
          "throws an uncaught TypeError on jsdom, which has no getClientRects on text nodes' ranges, from ProseMirror's scrollToSelection",
        doms: ["jsdom"]
      },
      {
        glob: "app/src/components/v-progress-circular.test.ts",
        reason:
          "native-dom gap: stroke-dasharray: 0, 78.5 serializes as 0px, 78.5px; Chromium 158 keeps the numbers"
      }
    ],
    commands: vitestCommands([])
  },
  {
    name: "mattermost",
    ecosystem: "react",
    tier: "apps",
    runner: "jest",
    cwd: join(defaultRoot, "mattermost", "webapp", "channels"),
    description: "Mattermost's web app (webapp/channels) Jest tests at 6ef31b4b, overriding jsdom.",
    // No happy-dom command: @happy-dom/jest-environment 20.9.0 fails 8343 of 18512 tests in
    // 896 of 1371 files (no window.alert or Notification, and console errors that the
    // project's setup turns into failures), too many to compare like for like.
    commands: withNativeDomArgs(
      jestCommands([], ["native-dom", "jsdom"], "../node_modules/jest/bin/jest.js"),
      // The config's testEnvironmentOptions.url is jsdom's option; native-dom's
      // Jest environment takes the document's URL from nativeDom.url.
      [
        "--testEnvironmentOptions",
        JSON.stringify({
          url: "http://localhost:8065",
          nativeDom: { url: "http://localhost:8065" }
        })
      ]
    ),
    excludedFiles: [
      {
        glob: "src/utils/syntax_highlighting_large_input\\.test\\.ts",
        reason: "CPU time budgets, not DOM behavior; they fail under load in every environment"
      }
    ]
  },
  {
    name: "n8n",
    ecosystem: "vue",
    tier: "apps",
    cwd: join(defaultRoot, "n8n", "packages", "frontend", "editor-ui"),
    description: "n8n's editor-ui (Vue 3) at 0aa1436b on Vitest 5, overriding its default jsdom.",
    commands: vitestCommands([]),
    excludedFiles: [
      {
        glob: "src/features/workflows/canvas/components/Canvas.test.ts",
        reason: "pins jsdom in a docblock, which overrides --environment"
      },
      // happy-dom 20.9's MutationObserver reads private fields on `this`, so
      // observe() and disconnect() throw when CodeMirror calls them through a
      // Vue reactive proxy: an unhandled error, which fails the run even with
      // the file's failing tests skipped.
      {
        glob: "src/features/shared/editors/components/InlineExpressionEditor/ExpressionOutput.test.ts",
        reason: "happy-dom 20.9's MutationObserver throws on a Vue proxy (unhandled error)",
        doms: ["happy-dom"]
      },
      {
        glob: "src/features/ndv/parameters/components/ParameterInput.test.ts",
        reason: "happy-dom 20.9's MutationObserver throws on a Vue proxy (unhandled error)",
        doms: ["happy-dom"]
      }
    ]
  },
  {
    name: "element-web",
    ecosystem: "react",
    tier: "apps",
    cwd: join(defaultRoot, "element-web", "apps", "web"),
    description:
      "Element Web's unit tests (React 19) at 2673d3f7 on Vitest 5, overriding the happy-dom its files pick.",
    // Its tests are written against happy-dom 21, newer than the harness's.
    ownHappyDom: true,
    commands: realworldConfigCommands()
  }
];

// Suites with too many known failures to list here keep them in
// benchmarks/realworld-known-failures/<suite>.json, grouped by reason.
for (const suite of suites) {
  const file = join(projectRoot, "benchmarks", "realworld-known-failures", `${suite.name}.json`);
  if (!existsSync(file)) {
    continue;
  }
  const { groups } = JSON.parse(readFileSync(file, "utf8")) as {
    groups: {
      reason: string;
      tests?: string[];
      patterns?: string[];
      bindingFeatures?: string[];
      withoutBindingFeatures?: string[];
      runInPlace?: boolean;
      doms?: DomEnvironment[];
    }[];
  };
  suite.knownFailures = [
    ...(suite.knownFailures ?? []),
    ...groups.flatMap(
      ({
        reason,
        tests = [],
        patterns = [],
        bindingFeatures,
        withoutBindingFeatures,
        runInPlace,
        doms
      }) => [
        ...tests.map((test) => ({
          test,
          reason,
          bindingFeatures,
          withoutBindingFeatures,
          runInPlace,
          doms
        })),
        ...patterns.map((test) => ({
          test,
          reason,
          bindingFeatures,
          withoutBindingFeatures,
          doms,
          pattern: true
        }))
      ]
    )
  ];
}

const options = parseArguments(process.argv.slice(2));
if (options.list) {
  printSuiteCatalog();
  process.exit(0);
}
const selectedSuites = selectSuites(options.suiteNames);
const nativeBinding = options.domEnvironments.includes("native-dom")
  ? checkNativeBinding(options.allowDebugBinding)
  : undefined;
if (options.layout && !nativeBinding?.features.includes("layout")) {
  console.error(
    nativeBinding
      ? "--layout needs a binding built with the layout feature; this one has none."
      : "--layout applies to native-dom runs; add native-dom to --dom."
  );
  process.exit(1);
}
const results: RunResult[] = [];
const ownCostRuns: OwnCostRun[] = [];
const realworldRepos = readRealworldRepos();
const checkouts: Record<string, ReturnType<typeof suiteCheckout>> = {};

for (const suite of selectedSuites) {
  if (!existsSync(suite.cwd)) {
    console.warn(
      `skip ${suite.name}: missing ${suite.cwd}; set it up with \`pnpm --filter @native-dom/bench bench:real:setup\``
    );
    continue;
  }
  const checkout = suiteCheckout(suite.cwd, realworldRepos);
  if (checkout) {
    checkouts[suite.name] = checkout;
    if (!checkout.pinned) {
      console.warn(
        `${suite.name}: ${checkout.dir} is at ${checkout.commit ?? "an unknown commit"}, not the commit benchmarks/realworld-repos.json pins`
      );
    }
  }

  const doms = options.domEnvironments.filter((dom) => {
    if (!suite.commands[dom]) {
      console.warn(`skip ${suite.name} [${dom}]: no command configured`);
      return false;
    }
    return true;
  });
  if (doms.length === 0) {
    continue;
  }

  console.log(`\n${suite.name} [${doms.join(", ")}]`);
  copySuiteConfigs(suite);
  const suiteModules = doms.includes("native-dom")
    ? linkNativeDomForSuite(
        suite.name,
        suite.cwd,
        suite.runner === "jest" ? "jest-environment-node" : "vitest"
      )
    : undefined;
  if (suite.runner === "jest" && doms.includes("happy-dom")) {
    linkHappyDomJestForSuite(suite.name, suite.cwd);
  }
  for (const file of applicableExcludedFiles(suite)) {
    console.log(`  excluded in every environment: ${file.glob} (${file.reason})`);
  }
  const knownFailures = applicableKnownFailures(suite);
  if (knownFailures.length > 0) {
    console.log(`  ${knownFailures.length} known failures, skipped in every environment`);
  }

  // Warmups run first for every environment. Measured runs then alternate
  // between environments, rotating the order each round, so drift in machine
  // load spreads across all of them instead of landing on one.
  const schedule: { dom: DomEnvironment; index: number; warmup: boolean }[] = [];
  for (let warmup = 0; warmup < options.warmupRuns; warmup++) {
    for (const dom of doms) {
      schedule.push({ dom, index: warmup - options.warmupRuns + 1, warmup: true });
    }
  }
  for (let round = 0; round < options.runs; round++) {
    for (let offset = 0; offset < doms.length; offset++) {
      const dom = doms[(round + offset) % doms.length];
      schedule.push({ dom, index: round + 1, warmup: false });
    }
  }

  for (const step of schedule) {
    const result = runSuite(suite, step.dom, step.index, suiteModules);
    if (!checkRun(suite, result, step.warmup ? "warmup" : `run ${result.index}`)) {
      break;
    }
    if (!step.warmup) {
      results.push(result);
    }
  }

  // The profiled runs come after the timed ones, so the profiler's overhead
  // stays out of the wall times, and alternate between environments the same
  // way.
  for (
    let round = 0;
    options.ownCost && !process.exitCode && round < options.ownCostRuns;
    round++
  ) {
    for (let offset = 0; offset < doms.length && !process.exitCode; offset++) {
      const dom = doms[(round + offset) % doms.length];
      const directory = join(
        projectRoot,
        "tmp",
        "realworld",
        "cpu-prof",
        `${suite.name}-${dom}-${round + 1}`
      );
      rmSync(directory, { recursive: true, force: true });
      mkdirSync(directory, { recursive: true });
      const result = runProfiledSuite(suite, dom, round + 1, suiteModules, directory);
      // The timed runs establish which tests pass. Tests that fail only under the
      // profiler (Mattermost's timing-sensitive ones) leave the profiles intact, so the
      // run still counts and the next environment still runs; a run that fails in any
      // other way stops the pass.
      const profiledFailures =
        result.exitCode !== 0 && !result.environmentError && result.failedTests.length > 0
          ? result.failedTests.filter((test) => !onlyAcceptedFailures(suite, [test]))
          : [];
      if (profiledFailures.length > 0 && !/^\s+Errors\s+\d/m.test(result.outputTail)) {
        console.warn(
          `[${dom}] profiled run ${round + 1}: ${profiledFailures.length} test(s) failed under the profiler; the run still counts:`
        );
        for (const test of profiledFailures) {
          console.warn(`  ${test}`);
        }
        console.log(`[${dom}] ${formatRun(`profiled run ${round + 1}`, result)}`);
      } else if (!checkRun(suite, result, `profiled run ${round + 1}`)) {
        break;
      }
      const library = domLibraryDirs(suite, dom, suiteModules);
      const profile = analyzeOwnCost(directory, library.dirs, library.environmentDirs);
      if (profile.workerProfiles === 0) {
        console.error(`${suite.name} [${dom}]: the profiled run wrote no worker CPU profile`);
        process.exitCode = 1;
        break;
      }
      // A lost or unreadable worker profile would leave that worker's DOM
      // time out of own cost, so the run fails; the profiles are kept and the
      // runs before it are still reported.
      if (profile.missingWorkerProfiles > 0 || profile.unreadableWorkerProfiles > 0) {
        if (profile.missingWorkerProfiles > 0) {
          console.error(
            `${suite.name} [${dom}]: ${profile.missingWorkerProfiles} Vitest worker(s) wrote no CPU profile`
          );
        }
        if (profile.unreadableWorkerProfiles > 0) {
          console.error(
            `${suite.name} [${dom}]: ${profile.unreadableWorkerProfiles} worker CPU profile(s) could not be read: ${profile.unreadableProfiles.join(", ")}`
          );
        }
        console.error(`  profiles kept in ${directory}`);
        process.exitCode = 1;
        break;
      }
      // Other processes' profiles (Vitest's main process) don't count toward
      // own cost; the run's JSON lists them.
      if (profile.unreadableProfiles.length > 0) {
        console.warn(
          `${suite.name} [${dom}]: skipped unreadable non-worker CPU profile(s): ${profile.unreadableProfiles.join(", ")}`
        );
      }
      ownCostRuns.push({
        suite: suite.name,
        dom,
        index: round + 1,
        wallMs: result.wallMs,
        ...(profiledFailures.length > 0 ? { failedTests: profiledFailures } : {}),
        // Jest reports no environment time; the profile measures it.
        environmentMs: suite.runner === "jest" ? profile.environmentCpuMs : result.environmentMs,
        ...profile
      });
      console.log(`[${dom}] ${formatOwnCostRun(profile)}`);
      if (options.keepProfiles) {
        console.log(`  profiles kept in ${directory}`);
      } else {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  }

  if (process.exitCode) {
    break;
  }
}

if (results.length > 0) {
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          nativeBinding,
          checkouts,
          results,
          summaries: summarizeSuites(results),
          ...(options.ownCost
            ? { ownCost: { runs: ownCostRuns, suites: summarizeOwnCost(results, ownCostRuns) } }
            : {})
        },
        null,
        2
      )
    );
  } else {
    printSummary(results);
    printComparison(results);
    printRuntimeHotPaths(results);
    if (options.ownCost) {
      printOwnCost(summarizeOwnCost(results, ownCostRuns));
    }
  }
}
if (nativeBinding?.profile === "debug") {
  console.error(debugBindingWarning(nativeBinding));
}

// The harness times native-dom installed from packed packages, as users get
// it (see realworld-install.ts), so first check that the install matches what
// it was installed from.
//
// It then checks the binding that the installed @native-dom/runtime loads. A
// debug build can be 30% slower on real suites, which is enough to reverse a
// comparison, so timings with it are refused unless explicitly allowed. See
// isDebugBinding for how a debug build is recognized.
function checkNativeBinding(allowDebug: boolean): NativeBinding {
  const stale = staleInstalledFiles();
  const installed = stale.length === 0 ? inspectInstalledBinding() : undefined;
  const path = installed?.path;
  if (path && bindingDiffersFrom(path)) {
    stale.push(`${path} differs from the release binding in ${readInstallSource()?.path}`);
  }
  if (stale.length > 0) {
    console.error(`The native-dom install in ${nativeDomInstallRoot} is stale:`);
    for (const problem of stale.slice(0, 5)) {
      console.error(`- ${problem}`);
    }
    console.error(
      "Reinstall it with `pnpm --filter @native-dom/bench bench:real:install` (see realworld-install.ts for its sources)."
    );
    process.exit(1);
  }
  if (!path) {
    throw new Error("Could not locate the native-dom binding loaded by @native-dom/runtime");
  }
  const bytes = statSync(path).size;
  const source = readInstallSource();
  const binding: NativeBinding = {
    path,
    bytes,
    profile: isDebugBinding(path) ? "debug" : "release",
    features: installed?.features ?? [],
    commit: source?.commit,
    dirty: source?.dirty,
    source: source?.path
  };
  if (binding.profile === "debug") {
    console.error(debugBindingWarning(binding));
    if (!allowDebug) {
      console.error(
        "Rebuild it with `pnpm --filter @native-dom/native-core build:native` and reinstall with `pnpm --filter @native-dom/bench bench:real:install`, or pass --allow-debug-binding to run anyway."
      );
      process.exit(1);
    }
  } else {
    const features = binding.features.length > 0 ? `, ${binding.features.join("+")}` : "";
    const layout = binding.features.includes("layout")
      ? `, layout ${layoutEnabled() ? "on" : "off"}`
      : "";
    const commit = binding.commit
      ? `, ${binding.commit.slice(0, 10)}${binding.dirty ? " dirty" : ""}`
      : "";
    console.log(
      `native-dom binding: ${path} (${formatBytes(bytes)}, release${features}${layout}${commit})`
    );
  }
  return binding;
}

// Loads @native-dom/native-core as the installed runtime does and returns the
// binding file it picked.
function debugBindingWarning(binding: NativeBinding): string {
  return [
    "",
    "!".repeat(72),
    `! native-dom binding is a DEBUG build (${formatBytes(binding.bytes)}): ${binding.path}`,
    "! Its timings are not comparable with happy-dom, jsdom, or the baselines.",
    "!".repeat(72)
  ].join("\n");
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Runs the suite with the config copied from benchmarks/realworld-configs,
// which reads NATIVE_DOM_REALWORLD_ENVIRONMENT.
function realworldConfigCommands(
  doms: DomEnvironment[] = domEnvironments
): Partial<Record<DomEnvironment, string[]>> {
  const command = [
    "pnpm",
    "exec",
    "vitest",
    "run",
    "--config",
    "vitest.native-dom.config.ts",
    "--reporter=dot"
  ];
  return Object.fromEntries([...doms, "turbo-dom"].map((dom) => [dom, command]));
}

// Suites whose upstream config cannot select the environment through
// --environment get a config of their own from benchmarks/realworld-configs,
// copied next to their upstream config before each run.
function copySuiteConfigs(suite: Suite): void {
  const directory = join(realworldConfigs, suite.name);
  if (!existsSync(directory)) {
    return;
  }
  for (const file of readdirSync(directory)) {
    copyFileSync(join(directory, file), join(suite.cwd, file));
    console.log(`  copied ${file} from benchmarks/realworld-configs/${suite.name}`);
  }
}

function vitestCommands(
  paths: string[],
  doms: DomEnvironment[] = domEnvironments
): Partial<Record<DomEnvironment, string[]>> {
  const command = (environment: string) => [
    "pnpm",
    "exec",
    "vitest",
    "run",
    "--environment",
    environment,
    ...paths,
    "--reporter=dot"
  ];
  return Object.fromEntries(
    doms.map((dom) => [dom, command(environmentModule(dom))] as [DomEnvironment, string[]])
  );
}

// Jest suites name the environment with --testEnvironment, which overrides
// the project's config. happy-dom runs use @happy-dom/jest-environment, which
// bench:real:install installs with the workspace's happy-dom.
function jestCommands(
  paths: string[],
  doms: DomEnvironment[] = domEnvironments,
  // Jest's CLI relative to the suite's cwd; a workspace member finds it hoisted.
  jest = "node_modules/jest/bin/jest.js"
): Partial<Record<DomEnvironment, string[]>> {
  const environment = (dom: DomEnvironment) =>
    dom === "native-dom"
      ? nativeDomJestEnvironment
      : dom === "happy-dom"
        ? happyDomJestEnvironment
        : "jest-environment-jsdom";
  return Object.fromEntries(
    doms.map((dom) => [
      dom,
      ["node", jest, "--ci", "--testEnvironment", environment(dom), ...paths]
    ])
  );
}

function withNativeDomArgs(
  commands: Partial<Record<DomEnvironment, string[]>>,
  args: string[]
): Partial<Record<DomEnvironment, string[]>> {
  const command = commands["native-dom"];
  return command ? { ...commands, "native-dom": [...command, ...args] } : commands;
}

// One --own-cost run. Vitest suites run under --cpu-prof; Jest suites under the
// rotating in-process profiler (realworld-jest-cpu-prof.cjs), whose workers'
// --cpu-prof profiles are lost past about 100 MB, and as --jest-shards consecutive
// --shard runs when asked, combined into one result.
function runProfiledSuite(
  suite: Suite,
  dom: DomEnvironment,
  index: number,
  suiteModules: string | undefined,
  directory: string
): RunResult {
  const nodeOptions = (...flags: string[]) =>
    [process.env.NODE_OPTIONS, `--require=${cpuProfileExit}`, ...flags].filter(Boolean).join(" ");
  if (suite.runner !== "jest") {
    return runSuite(suite, dom, index, suiteModules, {
      NODE_OPTIONS: nodeOptions("--cpu-prof", `--cpu-prof-dir=${directory}`)
    });
  }
  const env = {
    NODE_OPTIONS: nodeOptions(`--require=${jestCpuProfile}`),
    NATIVE_DOM_CPU_PROF_DIR: directory
  };
  const shards = options.jestShards;
  let combined: RunResult | undefined;
  for (let shard = 1; shard <= shards; shard++) {
    const part = runSuite(
      suite,
      dom,
      index,
      suiteModules,
      env,
      shards > 1 ? [`--shard=${shard}/${shards}`] : []
    );
    if (shards > 1) {
      console.log(`[${dom}] ${formatRun(`profiled run ${index} shard ${shard}/${shards}`, part)}`);
    }
    combined = combined
      ? {
          ...part,
          wallMs: combined.wallMs + part.wallMs,
          exitCode: combined.exitCode || part.exitCode,
          failedTests: [...combined.failedTests, ...part.failedTests],
          environmentError: combined.environmentError ?? part.environmentError,
          // The last failing shard's output, as a failing run reports.
          outputTail:
            part.exitCode !== 0 || combined.exitCode === 0 ? part.outputTail : combined.outputTail,
          outputFile: part.outputFile ?? combined.outputFile
        }
      : part;
    // A shard that crashed (no failing tests to name) ends the run.
    if (part.environmentError || (part.exitCode !== 0 && part.failedTests.length === 0)) {
      break;
    }
  }
  return combined!;
}

function runSuite(
  suite: Suite,
  dom: DomEnvironment,
  index: number,
  suiteModules: string | undefined,
  extraEnv: Record<string, string> = {},
  extraArgs: string[] = []
): RunResult {
  // Native-dom and happy-dom Jest paths point into the shared installs; use
  // the suite's copy.
  const localPath = (path: string) =>
    path.startsWith(happyDomJestModules + "/")
      ? join(happyDomJestSuiteModules(suite.name), relative(happyDomJestModules, path))
      : suiteModules
        ? suiteInstallPath(path, suiteModules)
        : path;
  const configuredCommand = suite.commands[dom];
  if (!configuredCommand) {
    throw new Error(`Suite ${suite.name} does not define a ${dom} command`);
  }
  const [command, ...configuredArgs] = configuredCommand.map(localPath);
  const args =
    suite.runner === "jest"
      ? [
          ...configuredArgs,
          ...knownFailureArgs(suite),
          ...extraArgs,
          // Jest's excludedFiles globs are path regexps. The flag replaces the
          // config's ignore patterns, so node_modules is ignored again.
          ...(applicableExcludedFiles(suite).length
            ? [
                "/node_modules/",
                ...applicableExcludedFiles(suite).map((file) => file.glob)
              ].flatMap((pattern) => ["--testPathIgnorePatterns", pattern])
            : [])
        ]
      : configuredArgs.includes("vitest")
        ? [
            ...configuredArgs,
            ...knownFailureArgs(suite),
            ...applicableExcludedFiles(suite).flatMap((file) => ["--exclude", file.glob]),
            `--reporter=${phaseReporter}`
          ]
        : configuredArgs;
  const start = performance.now();
  const result = spawnSync(command, args, {
    cwd: suite.cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      // Enabled for every DOM so a happy-dom or jsdom run that actually loads
      // native-dom, or a native-dom run that does not, is detected from its
      // setup profiles.
      NATIVE_DOM_VITEST_PROFILE: process.env.NATIVE_DOM_VITEST_PROFILE ?? "1",
      // Lets a suite's config select the environment itself, for configs where
      // the --environment flag does not apply, such as Vitest projects that set
      // their own environment.
      NATIVE_DOM_REALWORLD_DOM: dom,
      NATIVE_DOM_REALWORLD_ENVIRONMENT:
        dom === "happy-dom" && suite.ownHappyDom ? "happy-dom" : localPath(environmentModule(dom)),
      ...(dom === "native-dom" && options.runtimeProfile ? { NATIVE_DOM_RUNTIME_STATS: "1" } : {}),
      ...(dom === "native-dom" && options.layout ? { NATIVE_DOM_LAYOUT: "1" } : {}),
      ...suite.env?.[dom],
      ...options.env,
      ...extraEnv
    },
    maxBuffer: 128 * 1024 * 1024
  });
  const wallMs = performance.now() - start;
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  // Keep a failing run's whole output, with every failure's assertion.
  let outputFile: string | undefined;
  if (result.status !== 0) {
    const directory = join(projectRoot, "tmp", "realworld");
    mkdirSync(directory, { recursive: true });
    outputFile = join(directory, `${suite.name}-${dom}-${index}.log`);
    writeFileSync(outputFile, output);
  }
  const nativeDomProfile = summarizeNativeDomProfiles(parseNativeDomProfiles(output));
  const runtimeProfile = summarizeRuntimeProfiles(parseRuntimeProfiles(output));
  return {
    suite: suite.name,
    dom,
    index,
    exitCode: result.status,
    wallMs,
    tests: parseTestCounts(output),
    ...parseVitestDuration(output),
    ...parseVitestPhases(output),
    ...nativeDomProfile,
    ...environmentCheck(suite, dom, result.status, nativeDomProfile.nativeDomSetupCount ?? 0),
    ...runtimeProfile,
    outputTail: tail(output, 80),
    failedTests: suite.runner === "jest" ? failedJestTests(output) : failedTestLines(output),
    outputFile
  };
}

// Logs a run and reports whether it passed, accepting known failures that run
// in place. A failing run sets the exit code.
function checkRun(suite: Suite, result: RunResult, label: string): boolean {
  if (
    result.exitCode !== 0 &&
    // Unhandled errors still fail the run.
    !/^\s+Errors\s+\d/m.test(result.outputTail) &&
    onlyAcceptedFailures(suite, result.failedTests)
  ) {
    console.log(`  accepted known failures: ${result.failedTests.join(", ")}`);
    result.exitCode = 0;
  }
  console.log(`[${result.dom}] ${formatRun(label, result)}`);

  if (result.environmentError) {
    console.error(`${suite.name} [${result.dom}]: ${result.environmentError}`);
    process.exitCode = 1;
    return false;
  }
  if (result.exitCode !== 0) {
    console.error(result.outputTail);
    if (result.failedTests.length > 0) {
      console.error(`\n${result.failedTests.length} failing tests:`);
      for (const test of result.failedTests) {
        console.error(`  ${test}`);
      }
    }
    if (result.outputFile) {
      console.error(`full output: ${result.outputFile}`);
    }
    process.exitCode = 1;
    return false;
  }
  return true;
}

// The package directories whose frames count as the DOM library's in an
// --own-cost profile: the library the run's environment loads and the closure
// of its dependencies. For Jest suites the root is the environment package,
// whose lifecycle counts as environment time, and the closure stops at Jest's
// own packages (jest-environment-node, jest-mock, jest-util, ...).
function domLibraryDirs(
  suite: Suite,
  dom: DomEnvironment,
  suiteModules: string | undefined
): { dirs: string[]; environmentDirs: string[] } {
  let root: string | undefined;
  switch (dom) {
    case "native-dom":
      // @native-dom/vitest (or jest-environment), the runtime and native-core,
      // as the suite installs them.
      root = suiteModules
        ? join(suiteModules, "@native-dom", suite.runner === "jest" ? "jest-environment" : "vitest")
        : undefined;
      break;
    case "happy-dom": {
      if (suite.runner === "jest") {
        root = join(happyDomJestSuiteModules(suite.name), "@happy-dom", "jest-environment");
        break;
      }
      const vitest = suite.ownHappyDom ? findPackage(suite.cwd, "vitest") : undefined;
      root = vitest
        ? (findPackage(vitest, "happy-dom") ?? findPackage(suite.cwd, "happy-dom"))
        : findPackage(dirname(happyDomVitestEnvironment), "happy-dom");
      break;
    }
    case "turbo-dom":
      root = turboDomPackage();
      break;
    case "jsdom": {
      // Vitest's (or jest-environment-jsdom's) jsdom environment imports the
      // jsdom its own package resolves.
      const vitest = findPackage(
        suite.cwd,
        suite.runner === "jest" ? "jest-environment-jsdom" : "vitest"
      );
      root =
        suite.runner === "jest"
          ? vitest
          : ((vitest && findPackage(vitest, "jsdom")) ?? findPackage(suite.cwd, "jsdom"));
      break;
    }
  }
  if (!root) {
    throw new Error(`Could not find the ${dom} package for ${suite.name}`);
  }
  if (suite.runner !== "jest") {
    return { dirs: packageClosure([root]), environmentDirs: [] };
  }
  return {
    dirs: packageClosure([root], isJestPackage),
    environmentDirs: [realpathSync(root)]
  };
}

function summarizeOwnCost(
  results: RunResult[],
  runs: OwnCostRun[]
): Record<string, Partial<Record<DomEnvironment, OwnCostSummary>>> {
  const summaries: Record<string, Partial<Record<DomEnvironment, OwnCostSummary>>> = {};
  const median = (values: number[]) => summarize(values).median;
  for (const [label, profiled] of groupResults(runs)) {
    const [suite, dom] = splitSuiteLabel(label);
    // Environment setup from the timed runs, which the profiler does not slow
    // down; from the profiled runs when there were none.
    const timed = results
      .filter((result) => result.suite === suite && result.dom === dom)
      .map((result) => result.environmentMs)
      .filter((value): value is number => typeof value === "number");
    const environment = timed.length > 0 ? timed : profiled.map((run) => run.environmentMs ?? 0);
    const environmentMs = median(environment);
    const domCpuMs = median(profiled.map((run) => run.domCpuMs));
    summaries[suite] ??= {};
    summaries[suite][dom] = {
      environmentMs,
      domCpuMs,
      domSelfCpuMs: median(profiled.map((run) => run.domSelfCpuMs)),
      workerCpuMs: median(profiled.map((run) => run.workerCpuMs)),
      profiledRuns: profiled.length,
      ownCostMs: environmentMs + domCpuMs
    };
  }
  return summaries;
}

function printOwnCost(
  summaries: Record<string, Partial<Record<DomEnvironment, OwnCostSummary>>>
): void {
  const rows: string[][] = [];
  for (const [suite, byDom] of Object.entries(summaries)) {
    const native = byDom["native-dom"];
    for (const dom of allDomEnvironments) {
      const summary = byDom[dom];
      if (!summary) {
        continue;
      }
      rows.push([
        suite,
        dom,
        formatMs(summary.environmentMs),
        formatMs(summary.domCpuMs),
        formatMs(summary.domSelfCpuMs),
        formatMs(summary.workerCpuMs),
        formatMs(summary.ownCostMs),
        native && dom !== "native-dom" && native.ownCostMs > 0
          ? `${(summary.ownCostMs / native.ownCostMs).toFixed(2)}x`
          : ""
      ]);
    }
  }
  if (rows.length > 0) {
    printTable(
      [
        "suite",
        "dom",
        "env setup",
        "dom cpu",
        "dom self cpu",
        "worker cpu",
        "own cost",
        "vs native"
      ],
      rows
    );
  }
}

function formatOwnCostRun(profile: OwnCostProfile): string {
  return [
    "own cost profile:",
    `workers=${profile.workerProfiles}`,
    `workerCpu=${formatMs(profile.workerCpuMs)}`,
    `envSetupCpu=${formatMs(profile.environmentSetupCpuMs)}`,
    `domCpu=${formatMs(profile.domCpuMs)}`,
    `domSelfCpu=${formatMs(profile.domSelfCpuMs)}`,
    `domInEnvSetup=${formatMs(profile.domInEnvironmentSetupCpuMs)}`,
    // Jest only: the environment's lifecycle, which stands in for env time.
    ...(profile.environmentCpuMs > 0 ? [`envCpu=${formatMs(profile.environmentCpuMs)}`] : []),
    ...(profile.unreadableProfiles.length > 0
      ? [`unreadable=${profile.unreadableProfiles.length}`]
      : [])
  ].join(" ");
}

// Vitest's summary lists each failure once as " FAIL  [|project| ]file > test".
function failedTestLines(output: string): string[] {
  const failed = new Set<string>();
  for (const line of output.split("\n")) {
    const match = /^ FAIL +(?:\|[^|]+\| )?(.+ > .+)$/.exec(line);
    if (match) {
      failed.add(match[1].trim());
    }
  }
  return [...failed];
}

// Jest prints "● describe › test" headers for each failure. They are turned
// into "file > describe > test" names, as failedTestLines gives for Vitest,
// using the FAIL line of the file they follow.
function failedJestTests(output: string): string[] {
  const failed = new Set<string>();
  let file = "";
  for (const line of output.split("\n")) {
    const fileMatch = /^FAIL +(\S+)/.exec(line);
    if (fileMatch) {
      file = fileMatch[1];
      continue;
    }
    const match = /^ {2}● (.+ › .+|[^›]+)$/.exec(line);
    if (match && !match[1].startsWith("Console")) {
      failed.add(`${file} > ${match[1].trim().split(" › ").join(" > ")}`);
    }
  }
  return [...failed];
}

function environmentModule(dom: DomEnvironment): string {
  switch (dom) {
    case "native-dom":
      return nativeDomVitestEnvironment;
    case "happy-dom":
      return happyDomVitestEnvironment;
    case "jsdom":
      // Vitest's built-in environment, using the suite's own jsdom.
      return "jsdom";
    case "turbo-dom":
      // Vitest 5 takes an environment as a name or path; the object form in
      // turbo-dom's README is ignored and leaves the run on node.
      return join(turboDomPackage(), "src", "environment", "vitest.mjs");
  }
}

function turboDomPackage(): string {
  const directory = process.env.NATIVE_DOM_REALWORLD_TURBO_DOM;
  if (!directory || !existsSync(join(directory, "src", "environment", "vitest.mjs"))) {
    throw new Error(
      "turbo-dom runs need NATIVE_DOM_REALWORLD_TURBO_DOM, the directory of an installed @miaskiewicz/turbo-dom"
    );
  }
  return realpathSync(directory);
}

// A suite's config can set an environment that --environment does not
// override, so check from the setup profiles which DOM the run really used.
function environmentCheck(
  suite: Suite,
  dom: DomEnvironment,
  exitCode: number | null,
  nativeDomSetups: number
): Pick<RunResult, "environmentError"> {
  if (dom !== "native-dom" && nativeDomSetups > 0) {
    return {
      environmentError: `${nativeDomSetups} test files set up native-dom in a ${dom} run; the suite's config overrides --environment`
    };
  }
  if (
    dom === "native-dom" &&
    nativeDomSetups === 0 &&
    exitCode === 0 &&
    !suite.withoutDom &&
    // @native-dom/jest-environment prints no setup profiles; the command names
    // the environment with --testEnvironment, which a Jest config cannot override.
    suite.runner !== "jest"
  ) {
    return {
      environmentError:
        "no test file set up native-dom in a native-dom run; the suite's config overrides --environment"
    };
  }
  return {};
}

// The binding's features as the run uses them: windows are laid out only when
// the binding has layout and the run turns it on, as the environments keep
// layout off by default (see docs/design/defaults.md).
function effectiveFeatures(binding: NativeBinding | undefined): string[] {
  return (binding?.features ?? []).filter((feature) => feature !== "layout" || layoutEnabled());
}

function layoutEnabled(): boolean {
  return (options.env.NATIVE_DOM_LAYOUT ?? process.env.NATIVE_DOM_LAYOUT) === "1" || options.layout;
}

// Whether an entry scoped to environments applies to this run of the suite.
// It does when the run includes one of them, and then in every environment of
// the run, so a timed comparison still runs the same tests everywhere. A run
// without them, such as the default native-dom-only run that checks
// correctness, runs the tests another environment fails.
function appliesToRun(suite: Suite, doms: DomEnvironment[] | undefined): boolean {
  return !doms || options.domEnvironments.some((dom) => doms.includes(dom) && suite.commands[dom]);
}

function applicableExcludedFiles(suite: Suite): ExcludedFile[] {
  return (suite.excludedFiles ?? []).filter((file) => appliesToRun(suite, file.doms));
}

// The known failures for this run's binding and environments: entries scoped
// to binding features apply only when native-dom runs with a binding that has
// them all, entries scoped to absent features only when it lacks one, and entries scoped to environments as appliesToRun says.
function applicableKnownFailures(suite: Suite): KnownFailure[] {
  const features = new Set(effectiveFeatures(nativeBinding));
  return [
    ...(suite.knownFailures ?? []).filter(
      (failure) =>
        (failure.bindingFeatures ?? []).every((feature) => features.has(feature)) &&
        !(
          failure.withoutBindingFeatures?.length &&
          failure.withoutBindingFeatures.every((feature) => features.has(feature))
        ) &&
        appliesToRun(suite, failure.doms)
    ),
    ...skippedTests(suite)
  ];
}

// --skip-tests=<file>: a JSON object of suite name -> full test names to skip
// in every environment for this run only, so a comparison with a DOM that fails
// tests the suite's known failures don't list still runs the same tests.
function skippedTests(suite: Suite): KnownFailure[] {
  if (!options.skipTests) {
    return [];
  }
  const names = (JSON.parse(readFileSync(options.skipTests, "utf8")) as Record<string, string[]>)[
    suite.name
  ];
  return (names ?? []).map((test) => ({ test, reason: `listed in ${options.skipTests}` }));
}

// Skips the known failures by name with a negative lookahead on the full test
// name, so the rest of their files still runs.
function knownFailureArgs(suite: Suite): string[] {
  const knownFailures = applicableKnownFailures(suite);
  if (knownFailures.length === 0) {
    return [];
  }
  // Jest matches the pattern against the describe blocks and test title
  // joined by spaces, not by " > ".
  const separator = suite.runner === "jest" ? " " : " > ";
  const names = knownFailures
    .filter((failure) => !failure.runInPlace)
    .map((failure) =>
      failure.pattern
        ? failure.test.split(" > ").join(separator)
        : failure.test
            .split(" > ")
            .join(separator)
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    );
  if (names.length === 0) {
    return [];
  }
  return ["--testNamePattern", `^(?!(?:${names.join("|")})$)`];
}

// Whether a failed run failed only in known failures that run in place.
// failedTests start with the file, which the known-failure names leave out.
function onlyAcceptedFailures(suite: Suite, failedTests: string[]): boolean {
  const accepted = new Set(
    applicableKnownFailures(suite)
      .filter((failure) => failure.runInPlace)
      .map((failure) => failure.test)
  );
  return (
    failedTests.length > 0 &&
    failedTests.every((test) => accepted.has(test.slice(test.indexOf(" > ") + 3)))
  );
}

function parseVitestDuration(output: string): Partial<RunResult> {
  const durationMatch = /Duration\s+([\d.]+)(ms|s)\s+\(([^)]*)\)/.exec(output);
  if (!durationMatch) {
    return {};
  }

  const values: Partial<RunResult> = {
    durationMs: toMilliseconds(durationMatch[1], durationMatch[2])
  };

  for (const segment of durationMatch[3].split(",")) {
    const match = /\s*([a-zA-Z]+)\s+([\d.]+)(ms|s)\s*/.exec(segment);
    if (!match) {
      continue;
    }
    const metric = `${match[1]}Ms` as keyof RunResult;
    if (isTimingMetric(metric)) {
      values[metric] = toMilliseconds(match[2], match[3]);
    }
  }

  return values;
}

// Absolute phase sums from realworld-phase-reporter.ts. They replace the
// Duration line's phases, which Vitest 5 prints only as percentages.
function parseVitestPhases(output: string): Partial<RunResult> {
  const json = /\[native-dom:vitest-phases\]\s+(\{.*\})/.exec(output)?.[1];
  if (!json) {
    return {};
  }
  try {
    const phases = JSON.parse(json) as Partial<Record<string, number>>;
    const values: Partial<RunResult> = {};
    for (const metric of [
      "transformMs",
      "setupMs",
      "importMs",
      "testsMs",
      "environmentMs"
    ] as const) {
      const value = phases[metric];
      if (typeof value === "number") {
        values[metric] = value;
      }
    }
    return values;
  } catch {
    return {};
  }
}

function parseNativeDomProfiles(output: string): NativeDomVitestProfile[] {
  const profiles: NativeDomVitestProfile[] = [];
  for (const line of output.split(/\r?\n/)) {
    const json = line.match(/\[native-dom:vitest-profile\]\s+(\{.*\})/)?.[1];
    if (!json) {
      continue;
    }
    try {
      profiles.push(JSON.parse(json) as NativeDomVitestProfile);
    } catch {
      // Keep benchmark parsing resilient to partial worker output.
    }
  }
  return profiles;
}

function summarizeNativeDomProfiles(profiles: NativeDomVitestProfile[]): Partial<RunResult> {
  const setupProfiles = profiles.filter((profile) => profile.phase === "setup");
  if (setupProfiles.length === 0) {
    return {};
  }

  return {
    nativeDomSetupCount: setupProfiles.length,
    nativeDomSetupMs: sumProfileTiming(setupProfiles, "totalMs"),
    nativeDomPopulateGlobalMs: sumProfileTiming(setupProfiles, "populateGlobalMs"),
    nativeDomCreateWindowMs: sumProfileTiming(setupProfiles, "createWindowMs"),
    nativeDomHostCompatMs:
      sumProfileTiming(setupProfiles, "captureHostCompatMs") +
      sumProfileTiming(setupProfiles, "installHostCompatMs")
  };
}

function parseRuntimeProfiles(output: string): RuntimeProfile[] {
  const profiles: RuntimeProfile[] = [];
  for (const line of output.split(/\r?\n/)) {
    const json = line.match(/\[native-dom:runtime-profile\]\s+(\{.*\})/)?.[1];
    if (!json) {
      continue;
    }
    try {
      profiles.push(JSON.parse(json) as RuntimeProfile);
    } catch {
      // Keep benchmark parsing resilient to partial worker output.
    }
  }
  return profiles;
}

function summarizeRuntimeProfiles(profiles: RuntimeProfile[]): Partial<RunResult> {
  if (profiles.length === 0) {
    return {};
  }

  const nativeCalls: Record<string, number> = {};
  const operations: Record<string, number> = {};
  const wrapperKinds: Record<string, number> = {};
  let wrappersCreated = 0;
  let wrapperCacheHits = 0;
  let wrapperDocumentHits = 0;

  for (const profile of profiles) {
    mergeCounters(nativeCalls, profile.nativeCalls);
    mergeCounters(operations, profile.operations);
    mergeCounters(wrapperKinds, profile.wrappers?.byKind);
    wrappersCreated += profile.wrappers?.created ?? 0;
    wrapperCacheHits += profile.wrappers?.cacheHits ?? 0;
    wrapperDocumentHits += profile.wrappers?.documentHits ?? 0;
  }

  return {
    runtimeProfileCount: profiles.length,
    runtimeNativeCalls: sortedCounters(nativeCalls),
    runtimeOperations: sortedCounters(operations),
    runtimeWrappersCreated: wrappersCreated,
    runtimeWrapperCacheHits: wrapperCacheHits,
    runtimeWrapperDocumentHits: wrapperDocumentHits,
    runtimeWrapperKinds: sortedCounters(wrapperKinds)
  };
}

function mergeCounters(target: Record<string, number>, source: Record<string, number> = {}): void {
  for (const [key, value] of Object.entries(source)) {
    target[key] = (target[key] ?? 0) + value;
  }
}

function sortedCounters(counters: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(counters).sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0])
    )
  );
}

function sumProfileTiming(
  profiles: NativeDomVitestProfile[],
  field: keyof NativeDomVitestProfile
): number {
  return profiles.reduce((total, profile) => {
    const value = profile[field];
    return total + (typeof value === "number" ? value : 0);
  }, 0);
}

function isTimingMetric(
  metric: keyof RunResult
): metric is keyof Pick<
  RunResult,
  | "transformMs"
  | "setupMs"
  | "importMs"
  | "testsMs"
  | "environmentMs"
  | "nativeDomSetupMs"
  | "nativeDomPopulateGlobalMs"
  | "nativeDomCreateWindowMs"
  | "nativeDomHostCompatMs"
> {
  return (
    metric === "transformMs" ||
    metric === "setupMs" ||
    metric === "importMs" ||
    metric === "testsMs" ||
    metric === "environmentMs" ||
    metric === "nativeDomSetupMs" ||
    metric === "nativeDomPopulateGlobalMs" ||
    metric === "nativeDomCreateWindowMs" ||
    metric === "nativeDomHostCompatMs"
  );
}

function toMilliseconds(value: string, unit: string): number {
  const numeric = Number(value);
  return unit === "s" ? numeric * 1000 : numeric;
}

function selectSuites(names: string[]): Suite[] {
  const byName = new Set(names);
  const found = suites.filter((suite) => {
    if (byName.size > 0 && !byName.has(suite.name)) {
      return false;
    }
    if (suite.tier === "apps" && byName.size === 0 && !options.includeApps) {
      return false;
    }
    if (
      byName.size === 0 &&
      options.ecosystems.length === 0 &&
      !options.includeExtended &&
      suite.tier === "extended"
    ) {
      return false;
    }
    if (options.ecosystems.length > 0 && !options.ecosystems.includes(suite.ecosystem)) {
      return false;
    }
    return true;
  });
  const missing = [...byName].filter((name) => !suites.some((suite) => suite.name === name));
  if (missing.length > 0) {
    throw new Error(
      `Unknown suite(s): ${missing.join(", ")}. Known suites: ${suites.map((suite) => suite.name).join(", ")}`
    );
  }
  return found;
}

function parseArguments(args: string[]): {
  runs: number;
  warmupRuns: number;
  suiteNames: string[];
  ecosystems: Ecosystem[];
  domEnvironments: DomEnvironment[];
  includeExtended: boolean;
  includeApps: boolean;
  json: boolean;
  list: boolean;
  runtimeProfile: boolean;
  /** Adds CPU-profiled runs that measure each DOM library's own cost. */
  ownCost: boolean;
  ownCostRuns: number;
  /** Jest suites: runs each profiled run as N consecutive --shard runs. */
  jestShards: number;
  keepProfiles: boolean;
  allowDebugBinding: boolean;
  /** Lays out native-dom windows (NATIVE_DOM_LAYOUT=1); needs a layout binding. */
  layout: boolean;
  /** A JSON file of extra tests to skip per suite in this run; see skippedTests. */
  skipTests: string | undefined;
  env: Record<string, string>;
} {
  const parsed = {
    runs: 5,
    warmupRuns: 1,
    suiteNames: [] as string[],
    ecosystems: [] as Ecosystem[],
    domEnvironments: ["native-dom"] as DomEnvironment[],
    includeExtended: false,
    includeApps: false,
    json: false,
    list: false,
    runtimeProfile: false,
    ownCost: false,
    ownCostRuns: 1,
    jestShards: 1,
    keepProfiles: false,
    allowDebugBinding: false,
    layout: false,
    skipTests: undefined as string | undefined,
    env: {} as Record<string, string>
  };

  for (const arg of args) {
    if (arg === "--") {
      continue;
    }
    if (arg === "--json") {
      parsed.json = true;
      continue;
    }
    if (arg === "--extended") {
      parsed.includeExtended = true;
      continue;
    }
    if (arg === "--apps") {
      parsed.includeApps = true;
      continue;
    }
    if (arg === "--compare") {
      parsed.domEnvironments = [...domEnvironments];
      continue;
    }
    if (arg === "--list") {
      parsed.list = true;
      continue;
    }
    if (arg === "--allow-debug-binding") {
      parsed.allowDebugBinding = true;
      continue;
    }
    if (arg === "--runtime-profile") {
      parsed.runtimeProfile = true;
      continue;
    }
    if (arg === "--own-cost") {
      parsed.ownCost = true;
      continue;
    }
    if (arg === "--keep-profiles") {
      parsed.keepProfiles = true;
      continue;
    }
    if (arg === "--layout") {
      parsed.layout = true;
      continue;
    }
    const [name, value] = splitOption(arg);
    switch (name) {
      case "--runs":
        parsed.runs = positiveInteger(value, "--runs");
        break;
      case "--jest-shards":
        parsed.jestShards = positiveInteger(value, "--jest-shards");
        break;
      case "--own-cost-runs":
        parsed.ownCost = true;
        parsed.ownCostRuns = positiveInteger(value, "--own-cost-runs");
        break;
      case "--warmup":
        parsed.warmupRuns = positiveInteger(value, "--warmup");
        break;
      case "--suite":
        parsed.suiteNames.push(...value.split(",").filter(Boolean));
        break;
      case "--ecosystem":
        parsed.ecosystems.push(...parseEcosystems(value));
        break;
      case "--dom":
        parsed.domEnvironments = parseDomEnvironments(value);
        break;
      case "--skip-tests":
        parsed.skipTests = resolve(value);
        break;
      case "--env": {
        const separator = value.indexOf("=");
        if (separator === -1) {
          throw new Error("--env expects KEY=VALUE");
        }
        parsed.env[value.slice(0, separator)] = value.slice(separator + 1);
        break;
      }
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return parsed;
}

function parseDomEnvironments(value: string): DomEnvironment[] {
  const valid = new Set<DomEnvironment>(allDomEnvironments);
  const parsed = value
    .split(",")
    .filter(Boolean)
    .map((dom) => {
      if (!valid.has(dom as DomEnvironment)) {
        throw new Error(
          `Unknown DOM environment: ${dom}. Known environments: ${[...valid].join(", ")}`
        );
      }
      return dom as DomEnvironment;
    });
  if (parsed.length === 0) {
    throw new Error("--dom expects at least one environment");
  }
  return [...new Set(parsed)];
}

function parseEcosystems(value: string): Ecosystem[] {
  const valid = new Set<Ecosystem>(["react", "vue", "solid", "svelte", "lit", "non-ui"]);
  return value
    .split(",")
    .filter(Boolean)
    .map((ecosystem) => {
      if (!valid.has(ecosystem as Ecosystem)) {
        throw new Error(
          `Unknown ecosystem: ${ecosystem}. Known ecosystems: ${[...valid].join(", ")}`
        );
      }
      return ecosystem as Ecosystem;
    });
}

function splitOption(arg: string): [string, string] {
  const separator = arg.indexOf("=");
  return separator === -1 ? [arg, ""] : [arg.slice(0, separator), arg.slice(separator + 1)];
}

function positiveInteger(value: string | undefined, name: string): number {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 0) {
    throw new Error(`${name} expects a non-negative integer`);
  }
  return numeric;
}

function summarizeSuites(results: RunResult[]): Record<string, Record<string, Summary>> {
  const summaries: Record<string, Record<string, Summary>> = {};
  for (const [suite, suiteResults] of groupResults(results)) {
    summaries[suite] = {};
    for (const metric of [
      "wallMs",
      "durationMs",
      "environmentMs",
      "transformMs",
      "setupMs",
      "importMs",
      "testsMs",
      "nativeDomSetupCount",
      "nativeDomSetupMs",
      "nativeDomPopulateGlobalMs",
      "nativeDomCreateWindowMs",
      "nativeDomHostCompatMs",
      "runtimeProfileCount",
      "runtimeWrappersCreated",
      "runtimeWrapperCacheHits",
      "runtimeWrapperDocumentHits"
    ] as const) {
      const values = suiteResults
        .map((result) => result[metric])
        .filter((value): value is number => typeof value === "number");
      if (values.length > 0) {
        summaries[suite][metric] = summarize(values);
      }
    }
  }
  return summaries;
}

function groupResults<T extends { suite: string; dom: DomEnvironment }>(
  results: T[]
): Map<string, T[]> {
  const bySuite = new Map<string, T[]>();
  for (const result of results) {
    const key = suiteLabel(result);
    const suiteResults = bySuite.get(key) ?? [];
    suiteResults.push(result);
    bySuite.set(key, suiteResults);
  }
  return bySuite;
}

function summarize(values: number[]): Summary {
  const sorted = [...values].sort((left, right) => left - right);
  return {
    count: sorted.length,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    min: sorted[0],
    max: sorted[sorted.length - 1]
  };
}

function percentile(sorted: number[], percentileValue: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * percentileValue) - 1);
  return sorted[Math.max(0, index)];
}

function printSummary(results: RunResult[]): void {
  const summaries = summarizeSuites(results);
  const rows = Object.entries(summaries).map(([label, summary]) => {
    const [suite, dom] = splitSuiteLabel(label);
    return [
      suite,
      dom,
      String(summary.wallMs?.count ?? 0),
      formatMs(summary.wallMs?.median),
      formatMs(summary.wallMs?.p95),
      formatMs(summary.environmentMs?.median),
      formatMs(summary.transformMs?.median),
      formatMs(summary.setupMs?.median),
      formatMs(summary.importMs?.median),
      formatMs(summary.testsMs?.median),
      formatCount(summary.nativeDomSetupCount?.median),
      formatMs(summary.nativeDomSetupMs?.median),
      formatMs(summary.nativeDomPopulateGlobalMs?.median),
      formatMs(summary.nativeDomCreateWindowMs?.median),
      formatMs(summary.nativeDomHostCompatMs?.median),
      formatCount(summary.runtimeProfileCount?.median),
      formatCount(summary.runtimeWrappersCreated?.median)
    ];
  });

  printTable(
    [
      "suite",
      "dom",
      "runs",
      "wall med",
      "wall p95",
      "env med",
      "transform med",
      "setup med",
      "import med",
      "tests med",
      "nd setups",
      "nd setup med",
      "nd populate med",
      "nd window med",
      "nd host med",
      "rt profiles",
      "rt wrappers"
    ],
    rows
  );
}

function printRuntimeHotPaths(results: RunResult[]): void {
  const rows: string[][] = [];
  for (const [label, group] of groupResults(results)) {
    const [suite, dom] = splitSuiteLabel(label);
    const nativeCalls: Record<string, number> = {};
    const operations: Record<string, number> = {};
    const wrapperKinds: Record<string, number> = {};
    for (const result of group) {
      mergeCounters(nativeCalls, result.runtimeNativeCalls);
      mergeCounters(operations, result.runtimeOperations);
      mergeCounters(wrapperKinds, result.runtimeWrapperKinds);
    }
    if (Object.keys(nativeCalls).length > 0) {
      rows.push([suite, dom, "native", formatTopCounters(nativeCalls)]);
    }
    if (Object.keys(operations).length > 0) {
      rows.push([suite, dom, "operation", formatTopCounters(operations)]);
    }
    if (Object.keys(wrapperKinds).length > 0) {
      rows.push([suite, dom, "wrapper", formatTopCounters(wrapperKinds)]);
    }
  }

  if (rows.length > 0) {
    printTable(["suite", "dom", "kind", "top counters"], rows);
  }
}

function printComparison(results: RunResult[]): void {
  const bySuiteAndDom = new Map<string, Map<DomEnvironment, Summary>>();
  for (const [label, summary] of Object.entries(summarizeSuites(results))) {
    const [suite, dom] = splitSuiteLabel(label);
    const wall = summary.wallMs;
    if (!wall) {
      continue;
    }
    const byDom = bySuiteAndDom.get(suite) ?? new Map<DomEnvironment, Summary>();
    byDom.set(dom as DomEnvironment, wall);
    bySuiteAndDom.set(suite, byDom);
  }

  const withTurboDom = options.domEnvironments.includes("turbo-dom");
  const rows: string[][] = [];
  for (const [suite, byDom] of bySuiteAndDom) {
    const native = byDom.get("native-dom");
    if (!native || byDom.size < 2) {
      continue;
    }
    const cells = (dom: DomEnvironment) => {
      const wall = byDom.get(dom);
      return wall
        ? [
            formatSpread(wall),
            dom === "native-dom" ? "" : `${(wall.median / native.median).toFixed(2)}x`
          ]
        : ["-", "-"];
    };
    const [nativeWall] = cells("native-dom");
    const [happyWall, happyRatio] = cells("happy-dom");
    const [jsdomWall, jsdomRatio] = cells("jsdom");
    const row = [suite, nativeWall, happyWall, jsdomWall, happyRatio, jsdomRatio];
    rows.push(withTurboDom ? [...row, ...cells("turbo-dom")] : row);
  }

  if (rows.length > 0) {
    printTable(
      [
        "suite",
        "native wall (min-max)",
        "happy wall (min-max)",
        "jsdom wall (min-max)",
        "happy/native",
        "jsdom/native",
        ...(withTurboDom ? ["turbo wall (min-max)", "turbo/native"] : [])
      ],
      rows
    );
  }
}

function formatSpread(summary: Summary): string {
  return `${formatMs(summary.median)} (${formatMs(summary.min)}-${formatMs(summary.max)})`;
}

function suiteLabel(result: { suite: string; dom: DomEnvironment }): string {
  return `${result.suite}\0${result.dom}`;
}

function splitSuiteLabel(label: string): [string, DomEnvironment] {
  const [suite, dom] = label.split("\0");
  return [suite, dom as DomEnvironment];
}

function printSuiteCatalog(): void {
  printTable(
    ["suite", "ecosystem", "tier", "doms", "cwd", "description"],
    suites.map((suite) => [
      suite.name,
      suite.ecosystem,
      suite.tier,
      (Object.keys(suite.commands) as DomEnvironment[]).join(","),
      suite.cwd.replace(defaultRoot, "$NATIVE_DOM_REALWORLD_ROOT"),
      suite.description
    ])
  );
}

function printTable(headers: string[], rows: string[][]): void {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index].length))
  );
  const line = (cells: string[]) =>
    cells.map((cell, index) => cell.padEnd(widths[index])).join("  ");
  console.log(`\n${line(headers)}`);
  console.log(line(widths.map((width) => "-".repeat(width))));
  for (const row of rows) {
    console.log(line(row));
  }
}

function formatRun(label: string, result: RunResult): string {
  return [
    `${label}:`,
    `exit=${result.exitCode ?? "signal"}`,
    `passed=${result.tests ? `${result.tests.passed}/${result.tests.total}` : "-"}`,
    `wall=${formatMs(result.wallMs)}`,
    `duration=${formatMs(result.durationMs)}`,
    `env=${formatMs(result.environmentMs)}`,
    `transform=${formatMs(result.transformMs)}`,
    `setup=${formatMs(result.setupMs)}`,
    `import=${formatMs(result.importMs)}`,
    `tests=${formatMs(result.testsMs)}`,
    `ndSetups=${formatCount(result.nativeDomSetupCount)}`,
    `ndSetup=${formatMs(result.nativeDomSetupMs)}`,
    `ndPopulate=${formatMs(result.nativeDomPopulateGlobalMs)}`,
    `rtProfiles=${formatCount(result.runtimeProfileCount)}`,
    `rtWrappers=${formatCount(result.runtimeWrappersCreated)}`
  ].join(" ");
}

function formatTopCounters(counters: Record<string, number>, limit = 8): string {
  return Object.entries(counters)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, limit)
    .map(([name, count]) => `${name}=${count}`)
    .join(", ");
}

function formatCount(value: number | undefined): string {
  return value === undefined ? "-" : String(Math.round(value));
}

function formatMs(value: number | undefined): string {
  if (value === undefined) {
    return "-";
  }
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${value.toFixed(0)}ms`;
}

function tail(output: string, lines: number): string {
  return output.split(/\r?\n/).slice(-lines).join("\n");
}

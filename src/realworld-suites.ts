// The real-world suite catalog: each suite's commands per DOM environment, excluded
// files and known failures, with the command builders the entries use.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  happyDomJestEnvironment,
  nativeDomJestEnvironment,
  nativeDomVitestEnvironment,
  projectRoot,
  realworldRoot
} from "./realworld-native-dom.js";

export type Ecosystem = "react" | "vue" | "solid" | "svelte" | "lit" | "non-ui";
// "apps" suites are large open-source applications rather than libraries. They
// run only when named with --suite or selected with --apps, so --extended and
// --ecosystem select the same suites as before.
export type SuiteTier = "default" | "extended" | "apps";
export type DomEnvironment = "native-dom" | "happy-dom" | "jsdom" | "turbo-dom";

// The environments --compare runs. turbo-dom, a third-party DOM, runs only when
// --dom names it, from the package directory in NATIVE_DOM_REALWORLD_TURBO_DOM;
// the harness does not install it.
export const domEnvironments: DomEnvironment[] = ["native-dom", "happy-dom", "jsdom"];
export const allDomEnvironments: DomEnvironment[] = [...domEnvironments, "turbo-dom"];

export interface Suite {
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

export interface ExcludedFile {
  glob: string;
  reason: string;
  doms?: DomEnvironment[];
}

export interface KnownFailure {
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

export const defaultRoot = realworldRoot;
export const happyDomVitestEnvironment = join(
  projectRoot,
  "src",
  "happy-dom-vitest-environment.ts"
);

export const jsdomVmVitestEnvironment = join(projectRoot, "src", "jsdom-vm-vitest-environment.ts");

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

// Trilium client test files that pin jsdom in a docblock; see trilium-client.
const triliumJsdomFiles = [
  "src/plugins/plugin_print.spec.ts",
  "src/services/bookmark_jump_preview.spec.ts",
  "src/services/content_renderer_text.spec.ts",
  "src/services/link_targets_marks.spec.ts",
  "src/services/sanitize_content.spec.ts",
  "src/widgets/collections/presentation/model.spec.ts",
  "src/widgets/dialogs/confirm.spec.tsx",
  "src/widgets/sidebar/Backlinks.spec.tsx",
  "src/widgets/type_widgets/code/Code.spec.tsx",
  "src/widgets/type_widgets/handwriting/handwriting_export.spec.ts",
  "src/widgets/type_widgets/handwriting/handwriting_print.spec.ts",
  "src/widgets/type_widgets/markdown/Markdown.spec.ts",
  "src/widgets/type_widgets/mind_map/MindMap.spec.tsx",
  "src/widgets/type_widgets/mind_map/export.spec.ts",
  "src/widgets/type_widgets/text/ai_assistant_stream.spec.ts",
  "src/widgets/type_widgets/text/ai_quick_actions.spec.ts"
];

function mantineFiles(files: string[]): string {
  return `/packages/(?:${files.join("|")})$`;
}

export const suites: Suite[] = [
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
    commands: realworldConfigCommands(["native-dom", "happy-dom"]),
    excludedFiles: [
      {
        glob: "test/utils/index.spec.ts",
        reason:
          "isEmpty's test.each names a test after new Date() (%o), so its name, and the run's workload, changes every round (benchmark run #23)"
      }
    ]
  },
  {
    name: "tanstack-lit-query",
    ecosystem: "lit",
    tier: "extended",
    cwd: join(defaultRoot, "tanstack-query", "packages", "lit-query"),
    description: "Lit/custom-elements adapter tests, overriding jsdom to native-dom.",
    commands: vitestCommands([], ["native-dom", "happy-dom"])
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
      {
        test: "given a ScrollAreaViewport > keeps tabindex after the other viewport attributes",
        doms: ["native-dom"],
        reason:
          "expects tabindex last, but Chromium also lists style last because the inline style was not read before tabindex was set"
      },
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
    name: "antd",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "antd"),
    // vitest.config.ts is ant-design's Vitest port of its Jest suite; it leaves out
    // the demo, image, a11y and node tests and the files not yet ported.
    description:
      "Ant Design's component tests (React 19) at 2e65ea2e on its Vitest config, overriding its default jsdom.",
    excludedFiles: [
      {
        glob: "components/timeline/__tests__/semantic.test.tsx",
        reason: "never finishes on happy-dom 20.9: its worker spins at 100% CPU",
        doms: ["happy-dom"]
      }
    ],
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
  {
    name: "react-hook-form",
    ecosystem: "react",
    tier: "extended",
    runner: "jest",
    cwd: join(defaultRoot, "react-hook-form"),
    description: "React Hook Form's web Jest project at 6d23cafa, overriding its default jsdom.",
    // TEST_ENV=web leaves out the server project, which runs in node.
    env: Object.fromEntries(domEnvironments.map((dom) => [dom, { TEST_ENV: "web" }])),
    commands: {
      ...jestCommands(["--config", "scripts/jest/jest.config.js"]),
      // The project's own environment: jsdom with Node's fetch, Blob and FormData.
      jsdom: [
        "node",
        "node_modules/jest/bin/jest.js",
        "--ci",
        "--testEnvironment",
        "jest-fixed-jsdom",
        "--config",
        "scripts/jest/jest.config.js"
      ]
    }
  },
  {
    name: "radix-ui",
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "radix-ui"),
    description:
      "Radix UI primitives' unit project at 0c576f6a, moved to Vitest 5, overriding its default jsdom.",
    commands: realworldConfigCommands()
  },
  {
    name: "tiptap",
    // Mostly framework-agnostic editor tests, with React and Vue adapter tests.
    ecosystem: "react",
    tier: "extended",
    cwd: join(defaultRoot, "tiptap"),
    description:
      "TipTap's package tests at 9d52ccb7 on Vitest 5.0.5 (its vite-plus version), overriding its default happy-dom.",
    // Its tests are written against happy-dom 21, newer than the harness's.
    ownHappyDom: true,
    excludedFiles: [
      {
        glob: "packages/core/tests/integration/androidDelete.test.ts",
        reason:
          "throws uncaught TypeErrors on jsdom, which has no getClientRects on text nodes' ranges, from ProseMirror's scrollToSelection",
        doms: ["jsdom"]
      }
    ],
    commands: vitestCommands([])
  },
  {
    name: "svelte",
    ecosystem: "svelte",
    tier: "extended",
    cwd: join(defaultRoot, "svelte"),
    // The config runs the files that pick jsdom upstream in the harness's environment
    // and the rest on node, and leaves out runtime-xhtml and the Playwright tests.
    description:
      "Svelte's own tests at a096d546, moved to Vitest 5, overriding the jsdom its runtime, hydration, SSR and CSS suites pick.",
    commands: realworldConfigCommands()
  },
  // Applications, not libraries: see "Applications" in docs/harness.md.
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
        // happy-dom 21.0.4 (directus's own) doesn't match range syntax, so the shader is
        // never rendered there. On native-dom the dynamic import is still pending when the
        // synchronous tests end; the default pool lets it finish, but on a vm pool Vitest
        // strips the finished file's context and the import rejects in Vitest's canResolve.
        // Excluded from every run, not only realmPool, so all sides run the same tests.
        glob: "app/src/routes/login/login.test.ts",
        reason:
          "public-view renders its async ShaderBackground when (width >= 28.125rem) matches, as it does at 1024 px in Chromium 158 and native-dom; the tests don't await the import, so on vm pools (realmPool) it rejects after the file's teardown (4 unhandled rejections, reading 'config'); excluded everywhere so every side runs the same tests"
      },
      ...["v-progress-circular", "v-workspace-tile"].map((name) => ({
        glob: `app/src/components/${name}.test.ts`,
        reason:
          "snapshot expects the style attribute Vue writes through CSSOM before attributes set after it; it serializes after them, as in Chromium 158 (native-dom 430af58)"
      })),
      {
        glob: "app/src/interfaces/input-rich-text-html/value-sync.test.ts",
        reason:
          "throws an uncaught TypeError on jsdom, which has no getClientRects on text nodes' ranges, from ProseMirror's scrollToSelection",
        doms: ["jsdom"]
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
        glob: "src/experiments/quickjsExpressionShadow/compare.test.ts",
        reason:
          "valueType's it.each names two tests after DateTime.now() and new Date() (%s), so their names, and the run's workload, change every round (benchmark runs #22 and #23)"
      },
      {
        glob: "src/features/workflows/canvas/components/Canvas.test.ts",
        reason: "pins jsdom in a docblock, which overrides --environment"
      },
      // n8n's theme sets .cm-content's padding-top to var(--spacing--2xs), which
      // the tests never define, so it computes to 0px as in Chromium (jsdom
      // drops the declaration and keeps CodeMirror's 4px). user-event clicks at
      // (0, 0), now inside the line, and CodeMirror's posAtCoordsInline throws
      // when no child has a rect: n8n's setup mocks Range.getClientRects to
      // return none. jsdom throws the same way for a click at (5, 5).
      {
        glob: "src/features/shared/editors/components/SqlEditor/SQLEditor.test.ts",
        reason:
          "CodeMirror's mousedown throws without client rects once an undefined var() zeroes the content padding (unhandled error)"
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
      },
      // Async work that settles after the file ends: on the default pool the worker exits
      // first; on a vm pool (realmPool) it lands after Vitest's teardown, as with Directus's
      // login.test.ts. Excluded from every run so all sides run the same tests (native-dom t640).
      {
        glob: "src/features/credentials/components/CredentialIcon.test.ts",
        reason:
          "Icon.vue's unawaited import('./node-icons') settles after the file's module runner closes on vm pools (realmPool): 2 unhandled errors, \"Vite module runner has been closed\"; excluded everywhere so every side runs the same tests"
      },
      {
        glob: "src/experiments/workflowPreviewsAboveAssistant/components/WorkflowPreviewsAboveAssistant.test.ts",
        reason:
          "the same unawaited import('./node-icons') in Icon.vue: with a cold module cache it can outlast the file, and on vm pools (realmPool) each waiting icon then rejects after teardown (up to 34 unhandled errors, \"Vite module runner has been closed\"; native-dom t666); excluded everywhere so every side runs the same tests"
      },
      {
        glob: "src/features/ai/assistant/assistant.store.test.ts",
        reason:
          "spies on chatWithAssistant without a mock, so a real fetch to localhost:3000 is refused after the file's teardown on vm pools (realmPool), in some runs: up to 3 unhandled errors; excluded everywhere so every side runs the same tests"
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
    commands: realworldConfigCommands(),
    excludedFiles: [
      {
        glob: "src/components/views/avatars/DecoratedRoomAvatarView.test.tsx",
        reason:
          "binds window.matchMedia in a describe block, and jsdom has no matchMedia, so the file fails to load there (27 tests; benchmark runs #18 and #19)",
        doms: ["jsdom"]
      },
      {
        glob: "src/components/views/rooms/wysiwyg_composer/EditWysiwygComposer.test.tsx",
        reason:
          "under jsdom its emoji test loops until React's update-depth limit, and a dispatch after teardown then calls process.exit, which ends the whole run; left out of every environment of a run with jsdom, so they all run the same tests (benchmark run #23)",
        doms: ["jsdom"]
      }
    ]
  },
  {
    name: "chatwoot",
    ecosystem: "vue",
    tier: "apps",
    cwd: join(defaultRoot, "chatwoot"),
    description:
      "Chatwoot's dashboard, widget and portal tests (Vue 3) at 829c3ab2, moved to Vitest 5, overriding its default jsdom.",
    // The project's test script sets TZ=UTC.
    env: Object.fromEntries(domEnvironments.map((dom) => [dom, { TZ: "UTC" }])),
    excludedFiles: [
      {
        glob: "app/javascript/widget/store/modules/specs/conversation/actions.spec.js",
        reason:
          "constructs a vi.fn mock with new, which Vitest 4 and later reject; the unhandled rejection fails the run under every DOM"
      },
      {
        glob: "app/javascript/shared/helpers/specs/clipboard.spec.js",
        reason:
          "fails to load on happy-dom, whose getter-only navigator.clipboard makes the file's Object.assign onto navigator throw, as in Chromium",
        doms: ["happy-dom"]
      }
    ],
    commands: vitestCommands([])
  },
  {
    name: "trilium-client",
    ecosystem: "react",
    tier: "apps",
    cwd: join(defaultRoot, "trilium", "apps", "client"),
    description:
      "Trilium Notes' client (Preact) at 11f3e3fe on Vitest 5.1.2, overriding its default happy-dom.",
    // Its tests are written against happy-dom 21, newer than the harness's, and some
    // files set happy-dom settings in a docblock.
    ownHappyDom: true,
    excludedFiles: [
      ...triliumJsdomFiles.map((glob) => ({
        glob,
        reason:
          "pins jsdom in a docblock, which overrides the harness's environment, so every side would run jsdom"
      })),
      {
        glob: "src/services/shortcuts.spec.ts",
        reason:
          "assigns window.document at the top level, which is getter-only in Chromium 159 as in native-dom, so the file fails to load (72 tests)"
      }
    ],
    commands: vitestCommands([], ["native-dom", "happy-dom"])
  }
];

// Suites that run their own happy-dom name Vitest's built-in environment, which imports the
// happy-dom the suite's Vitest resolves, the one reports name; the harness's environment would
// load the monitor's.
for (const suite of suites) {
  const command = suite.commands["happy-dom"];
  if (suite.ownHappyDom && command) {
    suite.commands["happy-dom"] = command.map((arg) =>
      arg === happyDomVitestEnvironment ? "happy-dom" : arg
    );
  }
}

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

// args: paths and other Vitest options, after --environment.
function vitestCommands(
  args: string[],
  doms: DomEnvironment[] = domEnvironments
): Partial<Record<DomEnvironment, string[]>> {
  const command = (environment: string) => [
    "pnpm",
    "exec",
    "vitest",
    "run",
    "--environment",
    environment,
    ...args,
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

export function environmentModule(dom: DomEnvironment): string {
  switch (dom) {
    case "native-dom":
      return nativeDomVitestEnvironment;
    case "happy-dom":
      return happyDomVitestEnvironment;
    case "jsdom":
      // Vitest's built-in environment, using the suite's own jsdom; on a vm pool, a wrapper
      // that adds the Node globals the vm context lacks.
      return process.argv.some((arg) => /^--pool=vm/.test(arg))
        ? jsdomVmVitestEnvironment
        : "jsdom";
    case "turbo-dom":
      // Vitest 5 takes an environment as a name or path; the object form in
      // turbo-dom's README is ignored and leaves the run on node.
      return join(turboDomPackage(), "src", "environment", "vitest.mjs");
  }
}

export function turboDomPackage(): string {
  const directory = process.env.NATIVE_DOM_REALWORLD_TURBO_DOM;
  if (!directory || !existsSync(join(directory, "src", "environment", "vitest.mjs"))) {
    throw new Error(
      "turbo-dom runs need NATIVE_DOM_REALWORLD_TURBO_DOM, the directory of an installed @miaskiewicz/turbo-dom"
    );
  }
  return realpathSync(directory);
}

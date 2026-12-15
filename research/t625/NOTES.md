# t625: Chromium check of the two recorded matches

Probe: `research/t625/chromium-probe.cjs` in the container's Playwright Chromium (Chrome/158.0.8127.88),
viewport 1024x768, with element-web's Floating UI 1.8.0 UMD builds (utils.dom, core, dom concatenated,
passed as the first argument) and compound-web 10.5.0's tooltip middleware: placement top, offset(6),
flip({ crossAxis: false, fallbackAxisSideDirection: "start", padding: 5 }), shift({ padding: 5 }), arrow.

Result:

- `documentElement.clientWidth/clientHeight`: 1024 / 768 (native-dom the same; happy-dom 21 reports 0 / 0).
- Zero-size anchor and tooltip at the viewport's top-left (the test's geometry without layout):
  placement `bottom`, x 5, y 6, which is native-dom's `translate(5px, 6px)` with the arrow rotated.
- Real boxes (24 px anchor at the body's top, 120x30 tooltip): also `bottom`.
- `matchMedia("(width >= 28.125rem)")` and `(min-width: 28.125rem)`: both true (native-dom true / true;
  happy-dom 21.0.4 false / true).

Both known failures recorded in 603587d are confirmed Chromium matches.

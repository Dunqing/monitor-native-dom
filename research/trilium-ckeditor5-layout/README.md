# Layout gaps found by trilium-ckeditor5

Research reproductions for native-dom's board (t917, t935); not part of the harness.
Measured on 2026-12-22 with Chromium 159.0.8154.112 (Playwright 1.66) and native-dom
24547c2 (release binding, `register({ layout: true })`), Node 22.

```sh
node run.mjs chromium <page.html>
NATIVE_DOM_RUNTIME=<install>/node_modules/@native-dom/runtime/dist/register.js node run.mjs native-dom <page.html>
```

| Page                        | Measurement                                                                                            | Chromium 159        | native-dom 24547c2    |
| --------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------- | --------------------- |
| table-box-max-content.html  | `<table style="width:max-content">` in a 400px box: left, right, width                                 | 0, 2357.97, 2357.97 | 0, 400, 400           |
|                             | `<figure style="display:table;width:max-content">` around a `width:100%` table                         | 0, 2357.97, 2357.97 | 0, 400, 400           |
|                             | Control: the same figure with `display:block`                                                          | 0, 2357.97, 2357.97 | 0, 2357.97, 2357.97   |
|                             | `<figure style="display:table;width:stretch;margin:0 auto">` in a 300px box                            | 0, 300, 300         | 138.09, 161.91, 23.81 |
| flow-root-beside-float.html | flow-root `h2` with `min-width:min-content` after a 250px right float in a 300px box: left, right, top | 0, 300, 100         | 0, 50, 0              |
|                             | Control: a 100px flow-root div after a cleared float                                                   | 0, 100, 218         | 0, 100, 200           |
| collapsed-borders.html      | `border-collapse:collapse` 200px table, 1px borders: table right, bottom                               | 200, 20             | 200, 22               |
|                             | Last cell right, bottom                                                                                | 199.5, 19.5         | 199, 21               |
|                             | `elementFromPoint(cell right - 1, bottom - 1)`                                                         | TD                  | TD                    |

Notes:

- Table box: native-dom resolves `max-content` and `stretch` on a `display: table` box
  as if they were `auto` (shrink-to-fit inside the box for max-content; the table's own
  width for stretch). The block control matches.
- flow-root: native-dom narrows the box into the 50px left beside the float instead of
  moving it below the float, as CSS 2 §9.5 requires when the box's min-content width
  doesn't fit. The fitting control (100px wide box beside a cleared float, top 200 vs 218) also differs, because the `h2` above it is laid out 18px too high.
- Collapsed borders: native-dom gives the table each full border instead of half of the
  outer border to the table, so the table is 2px taller and the edge cells end on whole
  pixels. In the CKEditor test (a larger table) this moved the cell's corner off it, so
  `elementFromPoint` hit the table; in this small page the point still lands in the cell.

const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1024, height: 768 } });
  await p.setContent('<!doctype html><html><body></body></html>');
  await p.addScriptTag({ path: process.argv[2] });
  const r = await p.evaluate(async () => {
    const { computePosition, offset, flip, shift, arrow } = window.FloatingUIDOM;
    const out = { chromium: navigator.userAgent.match(/Chrome\/[\d.]+/)[0],
      clientW: document.documentElement.clientWidth, clientH: document.documentElement.clientHeight,
      range: matchMedia('(width >= 28.125rem)').matches, minWidth: matchMedia('(min-width: 28.125rem)').matches };
    const run = async (refStyle, floatStyle) => {
      document.body.innerHTML = '';
      const ref = document.createElement('div'); ref.style.cssText = refStyle;
      const fl = document.createElement('div'); fl.style.cssText = 'position:absolute;left:0;top:0;' + floatStyle;
      const ar = document.createElement('div'); ar.style.cssText = 'position:absolute;width:10px;height:10px';
      fl.append(ar); document.body.append(ref, fl);
      const res = await computePosition(ref, fl, { placement: 'top', middleware: [offset(6), flip({ crossAxis: false, fallbackAxisSideDirection: 'start', padding: 5 }), shift({ padding: 5 }), arrow({ element: ar })] });
      return { placement: res.placement, x: res.x, y: res.y };
    };
    // As in the test without layout: zero-size anchor and tooltip at the viewport's top-left.
    out.zeroBoxes = await run('position:absolute;left:0;top:0;width:0;height:0;margin:0', 'width:0;height:0;margin:0');
    // Same with real boxes: a 24px anchor at the body's top, a 120x30 tooltip.
    out.realBoxes = await run('width:24px;height:24px', 'width:120px;height:30px');
    return out;
  });
  console.log(JSON.stringify(r, null, 1)); await b.close();
})();

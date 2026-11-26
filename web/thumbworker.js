// CD Shelf — renders the grid's 3D case pictures off the main thread, so drawing (and reading back)
// a new case never stalls scrolling or clicks. Same model code as the page (case3d.js), on an
// OffscreenCanvas; the page falls back to rendering itself if this can't start.
self.document = { createElement: () => new OffscreenCanvas(1, 1) };
self.devicePixelRatio = 1;
self.matchMedia = () => ({ matches: false, addEventListener() {} });

const ready = (async () => {
  const base = new URL('/web/', self.location.href).href, three = `${base}vendor/three.module.min.js`;
  // workers don't see the page's import map: point every bare 'three' import at the real file
  const load = async (url) => {
    const src = await (await fetch(url)).text();
    return src.replaceAll("from 'three'", `from '${three}'`);
  };
  const blobUrl = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const room = blobUrl(await load(`${base}vendor/RoomEnvironment.js`));
  const rounded = blobUrl(await load(`${base}vendor/RoundedBoxGeometry.js`));
  const code = (await load(`${base}case3d.js`))
    .replace("from 'three/addons/RoomEnvironment.js'", `from '${room}'`)
    .replace("from 'three/addons/RoundedBoxGeometry.js'", `from '${rounded}'`);
  const mod = await import(blobUrl(code));
  return new mod.CaseThumbs();
})();

let chain = Promise.resolve();
self.onmessage = (e) => {
  const { id, a, artUrl } = e.data;
  chain = chain.then(async () => {
    try {
      const r = await ready;
      const blob = await r.render(a, artUrl ? new URL(artUrl, self.location.href).href : null);
      self.postMessage({ id, blob });
    } catch (err) { self.postMessage({ id, error: String(err?.message || err) }); }
  });
};

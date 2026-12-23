// Portada de la canción que está sonando, lista para mostrarse en la tablet (data:image/…).
// Se guarda la última para no volver a pedirla con cada tablet.

const MAX_BYTES = 400 * 1024;

export function imageDataUrl(buf) {
  if (!buf || buf.length < 12 || buf.length > MAX_BYTES) return null;
  const type = buf[0] === 0xff && buf[1] === 0xd8 ? 'jpeg' : buf.readUInt32BE(0) === 0x89504e47 ? 'png' : null;
  return type ? `data:image/${type};base64,${buf.toString('base64')}` : null;
}

export const trackKey = (t) => (t ? [t.app, t.title, t.artist, t.album].join('|') : '');

export function createArtwork({ driver, current }) {
  let last = { key: '', image: null };
  let job = null;
  return {
    async get() {
      const track = current();
      const key = trackKey(track);
      if (!track || !driver.artwork) return { key, image: null };
      if (last.key === key) return last;
      if (job?.key !== key) {
        const run = driver.artwork(track).then(imageDataUrl, () => null).then((image) => (last = { key, image }));
        job = { key, run };
      }
      return job.run;
    },
  };
}

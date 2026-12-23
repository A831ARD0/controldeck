// Peticiones HTTP y webhooks. Solo se devuelve si salió bien, nunca el contenido de la respuesta:
// así una tecla no sirve para leer lo que hay en tu red.

import { ActionError } from '../../shared/actions.js';

const TIMEOUT_MS = 10_000;
const NAME_RE = /^[\p{L}\p{N} ._-]{1,40}$/u;

export function createHttp({ store, fetchImpl }) {
  const creds = () => store.getIntegration('http')?.creds ?? [];

  return {
    options: () => creds().map((c) => ({ id: c.name, name: `${c.name} (${new URL(c.origin).host})` })),
    adminState: () => ({ configured: creds().length > 0, creds: creds().map(({ name, origin, header }) => ({ name, origin, header })) }),

    // Una credencial se manda únicamente al sitio para el que se guardó.
    addCredential({ name, url, header = 'Authorization', value }) {
      const n = String(name ?? '').trim();
      if (!NAME_RE.test(n)) throw new Error('Ponle un nombre corto a la credencial (letras, números, espacios, - y _)');
      let u;
      try { u = new URL(String(url ?? '').trim()); } catch { throw new Error('Dirección inválida: usa http:// o https://'); }
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Dirección inválida: usa http:// o https://');
      const h = String(header).trim() || 'Authorization';
      if (!/^[A-Za-z0-9-]{1,60}$/.test(h) || /^(host|content-length|connection|transfer-encoding)$/i.test(h)) throw new Error('Cabecera inválida');
      const v = String(value ?? '').trim();
      if (!v || v.length > 4096 || !/^[\x20-\x7e]+$/.test(v)) throw new Error('Escribe el valor de la credencial (solo texto simple, sin acentos)');
      const next = [...creds().filter((c) => c.name !== n), { name: n, origin: u.origin, header: h, value: v }];
      if (next.length > 20) throw new Error('Máximo 20 credenciales');
      store.setIntegration('http', { creds: next });
    },
    removeCredential(name) {
      const next = creds().filter((c) => c.name !== name);
      store.setIntegration('http', next.length ? { creds: next } : null);
    },

    async run(a, { answer } = {}) {
      let { url, body } = a;
      if (typeof answer === 'string') {
        url = url.replaceAll('{respuesta}', encodeURIComponent(answer));
        if (body) {
          let json = true;
          try { JSON.parse(body); } catch { json = false; }
          body = body.replaceAll('{respuesta}', () => (json ? JSON.stringify(answer).slice(1, -1) : answer));
        }
      }
      const target = new URL(url);
      const headers = { 'User-Agent': 'ControlDeck' };
      if (body) {
        headers['Content-Type'] = 'text/plain; charset=utf-8';
        try { JSON.parse(body); headers['Content-Type'] = 'application/json'; } catch {}
      }
      if (a.auth) {
        const c = creds().find((x) => x.name === a.auth);
        if (!c) throw new ActionError(`Esta computadora no tiene la credencial “${a.auth}”. Agrégala en su panel.`);
        if (c.origin !== target.origin) throw new ActionError(`La credencial “${a.auth}” solo se puede usar con ${c.origin}`);
        headers[c.header] = c.value;
      }
      let res;
      try {
        res = await fetchImpl(target.href, { method: a.method, headers, body: body || undefined, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (err) {
        throw new ActionError(err?.name === 'TimeoutError' ? `${target.host} no respondió en 10 segundos` : `No se pudo conectar con ${target.host}`);
      }
      res.body?.cancel?.().catch(() => {});
      if (res.status >= 300 && res.status < 400) throw new ActionError(`${target.host} redirige a otra dirección; usa la dirección final`);
      if (!res.ok) throw new ActionError(`${target.host} respondió con error ${res.status}`);
    },
  };
}

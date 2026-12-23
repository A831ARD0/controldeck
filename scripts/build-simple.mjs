#!/usr/bin/env node
// Compila el modo sencillo (web-simple/main.js) con sintaxis antigua. El resultado se guarda en
// el repositorio para que la app funcione sin compilar nada; una prueba revisa que esté al día.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = path.join(ROOT, 'web', 'simple.bundle.js');

export async function buildSimple() {
  const r = await build({
    entryPoints: [path.join(ROOT, 'web-simple', 'main.js')], bundle: true, write: false, format: 'iife', target: ['es2015'],
    charset: 'utf8', legalComments: 'none', absWorkingDir: ROOT, logLevel: 'warning', supported: { 'template-literal': true },
    banner: { js: '/* Generado con "npm run build:simple" a partir de web-simple/main.js. No editar a mano. */' },
    plugins: [{ name: 'rutas', setup(b) { b.onResolve({ filter: /^\/shared\// }, (a) => ({ path: path.join(ROOT, a.path) })); } }],
  });
  return r.outputFiles[0].text;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) { fs.writeFileSync(OUT, await buildSimple()); console.log('Listo: web/simple.bundle.js'); }

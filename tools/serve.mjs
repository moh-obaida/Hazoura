#!/usr/bin/env node
/** A small static server for local preview. Not needed in production. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

export function serve(folder, port = 0) {
  const root = resolve(folder);
  const server = createServer(async (request, response) => {
    try {
      let path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      if (path.endsWith('/')) path += 'index.html';
      let file = resolve(root, `.${path}`);
      const hidden = file.slice(root.length).split(sep).some((part) => part.startsWith('.'));
      if (!file.startsWith(root + sep) || hidden) throw new Error('outside');
      let body;
      try {
        body = await readFile(file);
      } catch (error) {
        if (error.code !== 'EISDIR') throw error;
        // Like Recode: /admin serves the folder's page without adding a slash.
        file = join(file, 'index.html');
        body = await readFile(file);
      }
      response.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      response.end(body);
    } catch {
      response.writeHead(404, { 'Content-Type': 'text/plain' });
      response.end('Not found');
    }
  });
  return new Promise((done) => server.listen(port, '127.0.0.1', () => done(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 4173);
  await serve(fileURLToPath(new URL('..', import.meta.url)), port);
  console.log(`Hazoura: http://localhost:${port}/`);
}

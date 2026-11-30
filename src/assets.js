// Bundled, minified, fingerprinted scripts and styles for production.
//
// Pages in public/ list their scripts and stylesheets one tag per file
// (the game page loads 18 scripts), which is easy to work on and slow to
// load. When a page is served, each run of neighbouring tags becomes one
// file: the scripts or styles are minified with esbuild and joined in the
// same order, and the result is served at /assets/<kind>-<hash>.<ext>
// with a year-long immutable cache. Change any file and its bundle gets a
// new name, so browsers never run stale code.
//
// Only neighbouring tags are joined (nothing moves past other markup).
// Within a run, stylesheets keep their order and go first, blocking
// scripts keep their order, and deferred scripts keep their order and go
// last: a deferred script runs after the page is parsed wherever its tag
// is, and moving a stylesheet earlier only means it's ready sooner. So the
// cascade and the order scripts run in are exactly what the page wrote.
// Scripts stay classic scripts: top-level names (CFB, Kids...) are left
// as they are, so files still share them across bundles.
//
// On by default when NODE_ENV=production; BUNDLE_ASSETS=false turns it
// off, BUNDLE_ASSETS=true turns it on anywhere. Off, pages are sent as
// written. A file esbuild can't parse leaves its run unbundled.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const YEAR = 365 * 24 * 60 * 60;
const SCRIPT_RE = /<script src="(\/js\/[A-Za-z0-9._-]+\.js)"( defer)?><\/script>/;
const STYLE_RE = /<link rel="stylesheet" href="(\/css\/[A-Za-z0-9._-]+\.css)" \/>/;
// A run: two or more script or stylesheet tags with only whitespace
// between them.
const RUN_RE = /(?:(?:<script src="\/js\/[A-Za-z0-9._-]+\.js"(?: defer)?><\/script>|<link rel="stylesheet" href="\/css\/[A-Za-z0-9._-]+\.css" \/>)\s*){2,}/g;

function bundlingEnabled(env = process.env) {
  if (env.BUNDLE_ASSETS === 'false') return false;
  if (env.BUNDLE_ASSETS === 'true') return true;
  return env.NODE_ENV === 'production';
}

function createAssets({ publicDir, env = process.env, logger = console } = {}) {
  const enabled = bundlingEnabled(env);
  let esbuild = null;
  const minified = new Map(); // file -> { mtimeMs, code }
  const bundles = new Map(); // name -> { body, type }
  const pages = new Map(); // html text -> rewritten html

  function minify(file, loader) {
    const full = path.join(publicDir, file);
    const stat = fs.statSync(full);
    const hit = minified.get(full);
    if (hit && hit.mtimeMs === stat.mtimeMs) return hit.code;
    if (!esbuild) esbuild = require('esbuild');
    const source = fs.readFileSync(full, 'utf8');
    const code = esbuild.transformSync(source, { loader, minify: true, legalComments: 'none', charset: 'utf8' }).code;
    minified.set(full, { mtimeMs: stat.mtimeMs, code });
    return code;
  }

  // The bundle for one run of tags, or null if a file couldn't be read or
  // minified (the run is then left as written).
  function bundle(files, kind) {
    try {
      const parts = files.map((f) => minify(f, kind === 'js' ? 'js' : 'css'));
      // Each script ends with a semicolon and newline so one file's last
      // statement can't run into the next file's first.
      const body = kind === 'js' ? parts.map((p) => `${p.trim().replace(/;?$/, ';')}\n`).join('') : parts.join('\n');
      const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
      const name = `${kind === 'js' ? 'js' : 'css'}-${hash}.${kind}`;
      if (!bundles.has(name)) bundles.set(name, { body, type: kind === 'js' ? 'application/javascript; charset=utf-8' : 'text/css; charset=utf-8' });
      return `/assets/${name}`;
    } catch (err) {
      logger.warn(`[assets] Couldn't bundle ${files.join(', ')}: ${err.message}`);
      return null;
    }
  }

  function rewriteRun(run) {
    const tags = run.match(/<script[^>]*><\/script>|<link [^>]*\/>/g) || [];
    const trailing = /\s*$/.exec(run)[0];
    const css = []; const blocking = []; const deferred = [];
    tags.forEach((tag) => {
      const sm = SCRIPT_RE.exec(tag);
      const cm = STYLE_RE.exec(tag);
      if (cm) css.push({ tag, file: cm[1] });
      else if (sm && sm[2]) deferred.push({ tag, file: sm[1] });
      else if (sm) blocking.push({ tag, file: sm[1] });
    });
    const out = [];
    const emit = (group, kind, make) => {
      if (!group.length) return;
      const url = group.length > 1 ? bundle(group.map((g) => g.file), kind) : null;
      if (url) out.push(make(url));
      else out.push(...group.map((g) => g.tag));
    };
    emit(css, 'css', (url) => `<link rel="stylesheet" href="${url}" />`);
    emit(blocking, 'js', (url) => `<script src="${url}"></script>`);
    emit(deferred, 'js', (url) => `<script src="${url}" defer></script>`);
    return out.join('\n') + trailing;
  }

  // The page with its script and style runs replaced by bundles.
  function rewrite(html) {
    if (!enabled) return html;
    const hit = pages.get(html);
    if (hit && env.NODE_ENV === 'production') return hit;
    const out = html.replace(RUN_RE, (run) => rewriteRun(run));
    if (pages.size > 200) pages.clear();
    pages.set(html, out);
    return out;
  }

  // Serves /assets/<name>.
  function middleware(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const m = /^\/assets\/((?:js|css)-[a-f0-9]{12}\.(?:js|css))$/.exec(req.path);
    if (!m) return next();
    const b = bundles.get(m[1]);
    if (!b) return res.status(404).type('text/plain').send('Not found');
    res.set('Cache-Control', `public, max-age=${YEAR}, immutable`);
    res.type(b.type).send(b.body);
  }

  // Builds every page's bundles up front, so a bundle a browser asks for
  // right after a restart (from a page it already has) is there.
  function warm() {
    if (!enabled) return 0;
    let n = 0;
    fs.readdirSync(publicDir).filter((f) => f.endsWith('.html')).forEach((f) => {
      try { rewrite(fs.readFileSync(path.join(publicDir, f), 'utf8')); n += 1; } catch (err) { /* skip */ }
    });
    return n;
  }

  return { enabled, rewrite, middleware, warm, bundles };
}

module.exports = { createAssets, bundlingEnabled };

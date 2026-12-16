// 3.8.24: Orb collects nothing. Fails when a known telemetry, analytics or error-reporting library enters a manifest, or when
// the sources call one of their hosts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (dir, keep) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = path.join(dir, e.name);
  if (e.isDirectory()) return ['node_modules', 'target', 'build', 'dist', '.git', 'renderer', '.gradle'].includes(e.name) ? [] : walk(full, keep);
  return keep(full) ? [full] : [];
});

// package names (npm), crates (Cargo) and artifacts (Gradle), matched as whole words of a dependency name
const PACKAGES = ['posthog', 'sentry', 'segment', 'analytics-node', 'mixpanel', 'amplitude', 'datadog', 'dd-trace', 'bugsnag', 'rollbar', 'logrocket', 'fullstory', 'hotjar', 'heap',
  'firebase-analytics', 'firebase-crashlytics', 'crashlytics', 'google-analytics', 'gtag', 'plausible', 'umami', 'rudderstack', 'honeycomb', 'newrelic', 'appsignal', 'countly', 'matomo',
  'appcenter', 'instabug', 'raygun', 'opentelemetry', 'otlp', 'tauri-plugin-aptabase', 'aptabase', 'telemetry'];
const HOSTS = ['posthog.com', 'sentry.io', 'segment.io', 'segment.com', 'mixpanel.com', 'amplitude.com', 'datadoghq.com', 'bugsnag.com', 'google-analytics.com', 'googletagmanager.com',
  'plausible.io', 'umami.is', 'rudderstack.com', 'honeycomb.io', 'newrelic.com', 'logrocket.com', 'fullstory.com', 'hotjar.com', 'app-measurement.com', 'crashlytics.com', 'aptabase.com', 'matomo.cloud'];
const word = (name) => new RegExp(`(^|[^a-z0-9])${name.replace(/[-.]/g, '[-._]?')}([^a-z0-9]|$)`, 'i');

test('package.json has no analytics or telemetry dependency', () => {
  const pkg = JSON.parse(read('package.json'));
  const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });
  const bad = names.filter((n) => PACKAGES.some((p) => word(p).test(n.replace(/^@/, '').replace(/\//g, '-'))));
  assert.deepEqual(bad, []);
});

test('Cargo.toml has no analytics or telemetry crate', () => {
  const deps = read('src-tauri/Cargo.toml').split(/\r?\n/).filter((l) => /^\s*[\w-]+\s*=/.test(l) || /^\s*\[.*dependencies/.test(l)).map((l) => l.split('=')[0].trim());
  const bad = deps.filter((n) => PACKAGES.some((p) => word(p).test(n)));
  assert.deepEqual(bad, []);
});

test('the Android Gradle files have no analytics or crash-reporting artifact', () => {
  const files = walk(path.join(root, 'android'), (f) => /\.(gradle|kts|toml|properties)$/.test(f));
  assert.ok(files.length > 0, 'the Gradle files were found');
  const bad = [];
  for (const f of files) for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (/^\s*\/\//.test(line)) continue;
    if (PACKAGES.some((p) => word(p).test(line))) bad.push(`${path.relative(root, f)}: ${line.trim()}`);
  }
  assert.deepEqual(bad, []);
});

test('no source calls the host of an analytics or tracking service', () => {
  const files = [
    ...walk(path.join(root, 'src'), (f) => /\.(m?js|jsx|cjs|html|json)$/.test(f) && !f.includes(`${path.sep}locales${path.sep}`)),
    ...walk(path.join(root, 'src-tauri', 'src'), (f) => f.endsWith('.rs')),
    ...walk(path.join(root, 'android'), (f) => /\.(kt|java|xml)$/.test(f)),
  ];
  assert.ok(files.length > 100);
  const bad = [];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const host of HOSTS) if (text.toLowerCase().includes(host)) bad.push(`${path.relative(root, f)}: ${host}`);
  }
  assert.deepEqual(bad, []);
});

test('the privacy section of the README states what the code does', () => {
  const readme = read('README.md');
  assert.match(readme, /^## Privacy$/m);
  assert.match(readme, /no telemetry, no analytics, no crash reporting and no usage tracking/);
  for (const host of ['api.github.com', 'FormSubmit']) assert.ok(readme.includes(host), host);
});

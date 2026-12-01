'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const compose = yaml.load(fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8'));

const STATELESS = ['migrations', 'productos', 'ordenes', 'stock', 'gateway', 'nginx', 'frontend'];
const APPS = ['productos', 'ordenes', 'stock', 'gateway'];
const NGINX_SERVICES = ['nginx', 'frontend'];
const SMALL_SERVICES = ['migrations', 'nginx', 'frontend'];
// postgres/redis publish ports and stateful services own a writable root on
// purpose; every other long-running container must declare a healthcheck.
const HEALTHCHECKED = ['postgres', 'redis', ...APPS, ...NGINX_SERVICES];
const STATEFUL = ['postgres', 'redis', 'jaeger'];

function service(name) {
  const definition = compose.services[name];
  assert.ok(definition, `compose service "${name}" must exist`);
  return definition;
}

function envOf(name) {
  return service(name).environment || {};
}

// Resolve compose's `${VAR:-default}` interpolation without needing a .env.
function defaultOf(value) {
  const match = /^\$\{[A-Z0-9_]+:-(.*)\}$/.exec(String(value));
  return match ? match[1] : value;
}

test('stateless services drop capabilities and run with a read-only root', () => {
  for (const name of STATELESS) {
    const svc = service(name);
    assert.deepEqual(svc.security_opt, ['no-new-privileges:true'], `${name}: security_opt`);
    assert.deepEqual(svc.cap_drop, ['ALL'], `${name}: cap_drop`);
    assert.equal(svc.read_only, true, `${name}: read_only root`);
    assert.ok(
      Array.isArray(svc.tmpfs) && svc.tmpfs.includes('/tmp:size=16m'),
      `${name}: writable /tmp tmpfs`
    );
    assert.equal(svc.pids_limit, NGINX_SERVICES.includes(name) ? 100 : 200, `${name}: pids_limit`);
    assert.equal(
      svc.mem_limit,
      SMALL_SERVICES.includes(name) ? '128m' : '256m',
      `${name}: mem_limit`
    );
    assert.equal(svc.cpus, SMALL_SERVICES.includes(name) ? 0.25 : 0.5, `${name}: cpus`);
    assert.equal(svc.logging && svc.logging.driver, 'json-file', `${name}: log driver`);
    assert.equal(svc.logging && svc.logging.options['max-size'], '10m', `${name}: log max-size`);
    assert.equal(svc.logging && svc.logging.options['max-file'], '3', `${name}: log max-file`);
  }
});

test('nginx keeps only the capabilities needed to bind 80 and drop workers', () => {
  const nginx = service('nginx');
  assert.deepEqual(nginx.cap_add, ['NET_BIND_SERVICE', 'CHOWN', 'SETUID', 'SETGID']);
  for (const mount of ['/var/cache/nginx:size=16m', '/var/run:size=1m']) {
    assert.ok(nginx.tmpfs.includes(mount), `nginx: tmpfs ${mount}`);
  }

  // The dashboard listens on 8080, so it never needs the privileged-port cap.
  const frontend = service('frontend');
  assert.deepEqual(frontend.cap_add, ['CHOWN', 'SETUID', 'SETGID']);
  for (const mount of ['/var/cache/nginx:size=16m', '/var/run:size=1m']) {
    assert.ok(frontend.tmpfs.includes(mount), `frontend: tmpfs ${mount}`);
  }
});

test('stateful services are the documented writable-root exception', () => {
  for (const name of STATEFUL) {
    assert.equal(service(name).read_only, undefined, `${name}: must keep a writable root`);
    assert.equal(service(name).cap_drop, undefined, `${name}: must keep its default caps`);
  }
});

test('every long-running service declares a healthcheck', () => {
  for (const name of HEALTHCHECKED) {
    assert.ok(service(name).healthcheck, `${name}: healthcheck`);
  }
  // Init container: success is its exit code, not a probe.
  assert.equal(service('migrations').healthcheck, undefined);
});

test('no service uses an unpinned image or :latest', () => {
  for (const [name, svc] of Object.entries(compose.services)) {
    if (!svc.image) continue;
    assert.doesNotMatch(svc.image, /:latest(@|$)/, `${name}: image must be pinned`);
    assert.match(
      svc.image,
      /(?::[^/@]+|@sha256:[0-9a-f]{64})$/,
      `${name}: image needs a tag or digest`
    );
  }
});

test('redis is internal-only', () => {
  assert.equal(service('redis').ports, undefined, 'redis must not publish a host port');
});

test('the DB pool and the shared cache URL are wired per service', () => {
  for (const name of APPS) {
    assert.equal(defaultOf(envOf(name).DB_POOL_MAX), '5', `${name}: DB_POOL_MAX`);
  }
  for (const name of ['productos', 'ordenes', 'stock']) {
    assert.equal(
      defaultOf(envOf(name).REDIS_URL),
      'redis://redis:6379',
      `${name}: shared REDIS_URL`
    );
  }
  assert.equal(service('ordenes').depends_on.redis.condition, 'service_healthy');
});

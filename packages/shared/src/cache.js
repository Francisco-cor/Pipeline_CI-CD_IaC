'use strict';

// SPDX-License-Identifier: MIT
// Fase 10.5 — Cache abstraction: Redis (ioredis) when REDIS_URL set, fallback to in-memory LRU
// Uso: const { get, set, del, wrap } = require('@erp/shared').cache;
// TTL en segundos, default env CACHE_TTL || 30

let redisClient = null;
let redisReady = false;
let memoryStore = new Map();

function getTtl() {
  const v = Number(process.env.CACHE_TTL);
  return Number.isFinite(v) && v > 0 ? v : 30;
}

function getMaxEntries() {
  const v = Number(process.env.CACHE_MAX_ENTRIES);
  return Number.isFinite(v) && v > 0 ? v : 500;
}

function getRedisUrl() {
  return process.env.REDIS_URL || process.env.CACHE_REDIS_URL || null;
}

function initRedis() {
  const url = getRedisUrl();
  if (!url) return null;
  if (redisClient) return redisClient;
  try {
    // Lazy require — ioredis es opcional en dev (memory fallback)
    // eslint-disable-next-line import/no-unresolved, global-require
    const IORedis = require('ioredis');
    redisClient = new IORedis(url, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy(times) {
        if (times > 3) return null;
        return Math.min(times * 200, 2000);
      },
    });
    redisClient.on('ready', () => {
      redisReady = true;
    });
    redisClient.on('error', () => {
      redisReady = false;
    });
    redisClient.on('close', () => {
      redisReady = false;
    });
    // connect async without blocking
    redisClient.connect().catch(() => {
      redisReady = false;
    });
  } catch (_e) {
    redisClient = null;
    redisReady = false;
  }
  return redisClient;
}

// Inicializa si hay URL (no bloquea)
if (getRedisUrl()) initRedis();

async function get(key) {
  if (redisReady && redisClient) {
    try {
      const raw = await redisClient.get(key);
      if (raw == null) return null;
      return JSON.parse(raw);
    } catch (_e) {
      // fallback to memory
    }
  }
  const entry = memoryStore.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryStore.delete(key);
    return null;
  }
  // Re-insert so the Map maintains least-recently-used order.
  memoryStore.delete(key);
  memoryStore.set(key, entry);
  return entry.value;
}

function setMemory(key, value, ttl) {
  memoryStore.delete(key);
  memoryStore.set(key, {
    value,
    expiresAt: Date.now() + ttl * 1000,
  });
  // Evict the least-recently-used entries when the configured cap is reached.
  while (memoryStore.size > getMaxEntries()) {
    const firstKey = memoryStore.keys().next().value;
    memoryStore.delete(firstKey);
  }
}

function deleteMemory(patternOrKey) {
  if (patternOrKey.endsWith('*')) {
    const prefix = patternOrKey.slice(0, -1);
    for (const key of Array.from(memoryStore.keys())) {
      if (key.startsWith(prefix)) memoryStore.delete(key);
    }
    return;
  }
  memoryStore.delete(patternOrKey);
}

async function set(key, value, ttlSeconds) {
  const ttl = ttlSeconds ?? getTtl();
  if (redisReady && redisClient) {
    try {
      await redisClient.set(key, JSON.stringify(value), 'EX', ttl);
    } catch (_e) {
      // fall through to the memory mirror
    }
  }
  // Always mirror: during a Redis outage the process keeps serving its most
  // recent writes instead of stampeding the database on every read.
  setMemory(key, value, ttl);
}

async function del(patternOrKey) {
  // soporta del exacto y del por prefijo con "*"
  if (redisReady && redisClient) {
    try {
      if (patternOrKey.endsWith('*')) {
        const prefix = patternOrKey.slice(0, -1);
        let cursor = '0';
        do {
          // eslint-disable-next-line no-await-in-loop
          const [next, keys] = await redisClient.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
          cursor = next;
          if (keys.length) {
            // eslint-disable-next-line no-await-in-loop
            await redisClient.del(...keys);
          }
        } while (cursor !== '0');
      } else {
        await redisClient.del(patternOrKey);
      }
    } catch (_e) {
      // The memory mirror is still invalidated below.
    }
  }
  deleteMemory(patternOrKey);
}

const inflight = new Map();

async function wrap(key, fn, ttlSeconds) {
  const cached = await get(key);
  if (cached !== null) return { value: cached, hit: true };
  if (inflight.has(key)) return { value: await inflight.get(key), hit: false, coalesced: true };

  const promise = (async () => {
    try {
      const value = await fn();
      await set(key, value, ttlSeconds);
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, promise);
  return { value: await promise, hit: false };
}

function getStats() {
  return {
    redisUrl: getRedisUrl() ? 'configured' : 'none',
    redisReady,
    memorySize: memoryStore.size,
    maxEntries: getMaxEntries(),
    ttl: getTtl(),
  };
}

function _resetForTests() {
  memoryStore = new Map();
  inflight.clear();
  if (redisClient) {
    try {
      redisClient.disconnect();
    } catch (_e) {
      // ignore
    }
    redisClient = null;
    redisReady = false;
  }
}

module.exports = {
  get,
  set,
  del,
  wrap,
  getStats,
  _resetForTests,
};

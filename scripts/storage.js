/**
 * Progress, favorites, preferences and admin edits, in IndexedDB.
 *
 * Every write that belongs together goes in one transaction, so an interrupted
 * save leaves the previous state intact rather than half of the new one. When
 * IndexedDB is unavailable the same calls work on memory and nothing is kept.
 * Browsers may still delete stored data (clearing site data, low disk space).
 */

export const DB_NAME = 'hazoura';
export const DB_VERSION = 2;
const TRAIL = '@trail';
const OPEN_TIMEOUT = 4000;
const BATCH = 5000;
// The appearance is mirrored here only so the page can paint it before the
// database opens. IndexedDB remains the record.
const APPEARANCE_KEY = 'hazoura:appearance';

/**
 * One function per schema version. Only ever add to this list: a migration must
 * keep the data of the versions before it.
 */
const MIGRATIONS = [
  (db) => {
    db.createObjectStore('session');
    db.createObjectStore('history', { keyPath: 'id' });
    db.createObjectStore('favorites', { keyPath: 'id' });
    db.createObjectStore('preferences');
    db.createObjectStore('cycles');
  },
  (db) => {
    db.createObjectStore('edits', { keyPath: 'id' }); // admin changes
    db.createObjectStore('meta');
  },
];

const KEY_PATHS = { history: 'id', favorites: 'id', edits: 'id' };
const memory = new Map();
let connection = null;

function openDatabase(version) {
  return new Promise((resolve, reject) => {
    const request = version ? indexedDB.open(DB_NAME, version) : indexedDB.open(DB_NAME);
    const timer = setTimeout(() => reject(new Error('database did not open')), OPEN_TIMEOUT);
    request.onupgradeneeded = (event) => {
      for (let v = event.oldVersion; v < DB_VERSION; v += 1) MIGRATIONS[v](request.result, request.transaction);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      // Let a newer copy of the site upgrade; reconnect on the next use.
      db.onversionchange = () => {
        db.close();
        connection = null;
      };
      db.onclose = () => {
        connection = null;
      };
      resolve(db);
    };
    request.onerror = (event) => {
      clearTimeout(timer);
      event.preventDefault();
      reject(request.error);
    };
  });
}

/** The open database, or null when the browser will not give us one. */
function database() {
  connection ??= (async () => {
    try {
      return await openDatabase(DB_VERSION);
    } catch (error) {
      // An older tab meeting a newer database: new stores are only additions.
      if (error?.name === 'VersionError') return openDatabase().catch(() => null);
      return null;
    }
  })();
  return connection;
}

const promised = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

function memoryStore(name) {
  if (!memory.has(name)) memory.set(name, new Map());
  const map = memory.get(name);
  return {
    get: (key) => Promise.resolve(map.get(key)),
    getAll: () => Promise.resolve([...map.values()]),
    getAllKeys: () => Promise.resolve([...map.keys()]),
    put: (value, key) => void map.set(key ?? value[KEY_PATHS[name]], structuredClone(value)),
    delete: (key) => void map.delete(key),
    clear: () => map.clear(),
  };
}

function realStore(store) {
  return {
    get: (key) => promised(store.get(key)),
    getAll: () => promised(store.getAll()),
    getAllKeys: () => promised(store.getAllKeys()),
    put: (value, key) => void (key === undefined ? store.put(value) : store.put(value, key)),
    delete: (key) => void store.delete(key),
    clear: () => void store.clear(),
  };
}

/**
 * Runs `work` in one transaction. `work` must queue all its requests at once
 * (no waiting in between) and may return promises to read. `now` commits without
 * waiting to hear back from the requests, so a reload or a closed tab straight
 * after a tap does not drop the save.
 */
async function transaction(names, mode, work, now = false) {
  const db = await database();
  if (!db) {
    return Promise.all(work(Object.fromEntries(names.map((n) => [n, memoryStore(n)]))) ?? []);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    let reads = [];
    tx.oncomplete = () => resolve(Promise.all(reads));
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
    try {
      reads = work(Object.fromEntries(names.map((n) => [n, realStore(tx.objectStore(n))]))) ?? [];
      if (now) tx.commit?.();
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

/** A write that reports failure instead of throwing. */
async function write(names, work, now) {
  try {
    await transaction(names, 'readwrite', work, now);
    return true;
  } catch {
    return false;
  }
}

async function read(names, work, fallback) {
  try {
    return await transaction(names, 'readonly', work);
  } catch {
    return fallback;
  }
}

export async function isAvailable() {
  return Boolean(await database());
}

// ---------------------------------------------------------------- Other tabs

const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel(DB_NAME) : null;

export function announce(type) {
  channel?.postMessage({ type });
}

export function onOtherTab(listener) {
  channel?.addEventListener('message', ({ data }) => listener(data?.type));
}

// ---------------------------------------------------------------- Progress

const text = (value) => typeof value === 'string' && value.length > 0;
const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

function cleanPreferences(saved) {
  return {
    mode: oneOf(saved?.mode, ['system', 'light', 'dark'], 'system'),
    text: oneOf(saved?.text, ['standard', 'large'], 'standard'),
  };
}

function cleanSession(saved) {
  return {
    category: text(saved?.category) ? saved.category : 'all',
    difficulty: oneOf(saved?.difficulty, ['all', 'easy', 'medium', 'hard'], 'all'),
    revealed: saved?.revealed === true,
    cursor: Number.isInteger(saved?.cursor) ? saved.cursor : undefined,
    current: text(saved?.current?.id) && text(saved.current.question) && text(saved.current.answer) ? saved.current : null,
  };
}

/** Everything the card page needs. Damaged records are dropped, not trusted. */
export async function loadState() {
  await migrateLocalStorage();
  const [session, records, favorites, preferences, cycleKeys, cycleValues] = await read(
    ['session', 'history', 'favorites', 'preferences', 'cycles'],
    (s) => [
      s.session.get('current'),
      s.history.getAll(),
      s.favorites.getAll(),
      s.preferences.get('appearance'),
      s.cycles.getAllKeys(),
      s.cycles.getAll(),
    ],
    [undefined, [], [], undefined, [], []],
  );

  const trail = records.find((r) => r.id === TRAIL)?.ids;
  const cycles = {};
  cycleKeys.forEach((key, i) => {
    const [kind, name] = String(key).split(/:(.*)/s);
    cycles[name] ??= {};
    if (kind === 'queue' && Array.isArray(cycleValues[i])) cycles[name].queue = cycleValues[i].filter(text);
    if (kind === 'at') Object.assign(cycles[name], { position: cycleValues[i]?.position, round: cycleValues[i]?.round });
  });

  const clean = cleanSession(session);
  return {
    session: clean,
    deck: {
      seen: records.filter((r) => text(r.id) && r.id !== TRAIL).map((r) => r.id),
      history: Array.isArray(trail) ? trail.filter(text) : [],
      cursor: clean.cursor,
      cycles,
    },
    favorites: favorites
      .filter((f) => text(f.id))
      .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0))
      .map((f) => f.id),
    preferences: cleanPreferences(preferences),
  };
}

/** Saves the card position and the deck's changes together. */
export async function saveProgress(session, history, changes) {
  const ok = await write(['session', 'history', 'cycles'], (s) => {
    if (changes.cleared) {
      s.history.clear();
      s.cycles.clear();
    }
    s.session.put(session, 'current');
    s.history.put({ id: TRAIL, ids: history });
    for (const id of changes.removed) s.history.delete(id);
    for (const id of changes.added) s.history.put({ id, at: Date.now() });
    for (const [key, queue] of changes.queues) s.cycles.put(queue, `queue:${key}`);
    for (const [key, at] of changes.positions) s.cycles.put(at, `at:${key}`);
  });
  if (ok) announce(changes.cleared ? 'reset' : 'progress');
  return ok;
}

export async function setFavorite(id, saved) {
  const ok = await write(['favorites'], (s) => {
    if (saved) s.favorites.put({ id, savedAt: Date.now() });
    else s.favorites.delete(id);
  }, true);
  if (ok) announce('favorites');
  return ok;
}

export async function savePreferences(preferences) {
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(preferences));
  } catch {
    // Only the first paint depends on this copy.
  }
  const ok = await write(['preferences'], (s) => s.preferences.put(preferences, 'appearance'));
  if (ok) announce('preferences');
  return ok;
}

/** Asks the browser not to evict our data. It may say no. */
export function requestPersistence() {
  navigator.storage?.persist?.().catch(() => {});
}

/** Carries over progress saved by the first version, which used LocalStorage. */
async function migrateLocalStorage() {
  let old;
  try {
    const get = (key) => JSON.parse(localStorage.getItem(`hazoura:${key}`));
    old = { deck: get('deck'), favorites: get('favorites'), settings: get('settings'), current: get('current') };
  } catch {
    return;
  }
  if (!old.deck && !old.favorites && !old.settings) return;
  if (!(await isAvailable())) return;

  const ok = await write(['session', 'history', 'favorites', 'preferences'], (s) => {
    const history = Array.isArray(old.deck?.history) ? old.deck.history : [];
    s.history.put({ id: TRAIL, ids: history });
    for (const id of Array.isArray(old.deck?.seen) ? old.deck.seen.filter(text) : []) s.history.put({ id, at: 0 });
    (Array.isArray(old.favorites) ? old.favorites.filter(text) : []).forEach((id, i) => {
      s.favorites.put({ id, savedAt: Date.now() - i });
    });
    s.session.put(cleanSession({ ...old.settings, cursor: old.deck?.cursor, current: old.current }), 'current');
    s.preferences.put(cleanPreferences(old.settings), 'appearance');
  });
  if (!ok) return;
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(cleanPreferences(old.settings)));
    for (const key of ['deck', 'favorites', 'settings', 'current', 'categories']) localStorage.removeItem(`hazoura:${key}`);
  } catch {
    // The copy in IndexedDB is complete either way.
  }
}

// ---------------------------------------------------------------- Admin edits

/** Local changes to the collection, by question id. */
export async function loadEdits() {
  const [records] = await read(['edits'], (s) => [s.edits.getAll()], [[]]);
  return new Map(
    records.filter((r) => text(r.id) && (r.op === 'put' || r.op === 'delete')).map((r) => [r.id, r]),
  );
}

/** Writes and removes edit records in batches. Throws if a batch fails. */
export async function saveEdits(puts, removals = []) {
  const total = Math.max(puts.length, removals.length);
  for (let start = 0; start < total; start += BATCH) {
    await transaction(['edits'], 'readwrite', (s) => {
      for (const record of puts.slice(start, start + BATCH)) s.edits.put(record);
      for (const id of removals.slice(start, start + BATCH)) s.edits.delete(id);
    });
  }
  announce('edits');
}

export async function readMeta(key) {
  const [value] = await read(['meta'], (s) => [s.meta.get(key)], [undefined]);
  return value;
}

export function writeMeta(key, value) {
  return write(['meta'], (s) => s.meta.put(value, key));
}

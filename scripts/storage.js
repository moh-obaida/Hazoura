/**
 * LocalStorage with a memory fallback, so the site still works when storage is
 * blocked or full (private windows, strict privacy settings).
 */

const PREFIX = 'hazoura:';
const memory = new Map();

export function read(key, fallback = null) {
  try {
    const raw = memory.has(key) ? memory.get(key) : localStorage.getItem(PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function write(key, value) {
  const raw = JSON.stringify(value);
  try {
    localStorage.setItem(PREFIX + key, raw);
    memory.delete(key);
  } catch {
    memory.set(key, raw);
  }
}

export const DEFAULT_SETTINGS = Object.freeze({
  category: 'all',
  difficulty: 'all',
  mode: 'system',
  text: 'standard',
});

export function readSettings() {
  return { ...DEFAULT_SETTINGS, ...read('settings', {}) };
}

export function writeSettings(settings) {
  write('settings', settings);
}

/** Newest first. Read fresh each time so two open tabs do not erase each other. */
export function readFavorites() {
  const list = read('favorites', []);
  return Array.isArray(list) ? list : [];
}

export function toggleFavorite(id) {
  const list = readFavorites();
  const index = list.indexOf(id);
  if (index === -1) list.unshift(id);
  else list.splice(index, 1);
  write('favorites', list);
  return index === -1;
}

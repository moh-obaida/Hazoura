import { Deck, createLibrary, matches } from './questions.js';
import * as storage from './storage.js';

const DIFFICULTY_NAMES = { easy: 'سهل', medium: 'متوسط', hard: 'صعب' };

const $ = (id) => document.getElementById(id);
const ui = {
  card: $('card'), face: $('face'), question: $('question'), answer: $('answer'),
  answerText: $('answer-text'), explanation: $('explanation'), source: $('source'),
  cardCategory: $('card-category'), cardDifficulty: $('card-difficulty'),
  favorite: $('favorite'), reveal: $('reveal'), previous: $('previous'), next: $('next'),
  category: $('category'), settings: $('settings'), favorites: $('favorites'),
  saved: $('saved'), favoritesNote: $('favorites-note'),
  reset: $('reset'), resetConfirm: $('reset-confirm'), resetDone: $('reset-done'),
  offline: $('offline'), update: $('update'),
};

const settings = { category: 'all', difficulty: 'all', mode: 'system', text: 'standard' };
const deck = new Deck();
const library = createLibrary(new URL('../questions/', import.meta.url), (list) => deck.add(list));
const categoryNames = new Map();
let favorites = []; // newest first
let session = null; // the saved session, until it has been applied
let saving = Promise.resolve();

let shown = null; // the question on the card
let revealed = false;
let busy = false;
let notice = null; // what the card says when there is no question

// ---------------------------------------------------------------- Card

const ICONS = new Set([...document.querySelectorAll('.sprite symbol')].map((s) => s.id));
const icon = (category) => (ICONS.has(`i-${category}`) ? `#i-${category}` : '#i-all');

function showIcon(category) {
  $('card-icon').setAttribute('href', icon(category));
}

function setRevealed(value) {
  revealed = value;
  ui.card.classList.toggle('is-revealed', value);
  ui.answer.hidden = !value;
  ui.reveal.setAttribute('aria-expanded', String(value));
  ui.reveal.textContent = value ? 'أخفِ الإجابة' : 'اكشف الإجابة';
  // The filled button is always the likely next step.
  ui.reveal.classList.toggle('primary', !value);
  ui.next.classList.toggle('primary', value);
}

function setOptional(element, text) {
  element.textContent = text ?? '';
  element.hidden = !text;
}

function sizeFor(text) {
  if (text.length > 170) return 'long';
  if (text.length > 80) return 'medium';
  return 'short';
}

/** `changed` is also true when moving lands on the same card again. */
function render(question, changed = question.id !== shown?.id) {
  shown = question;
  notice = null;
  if (changed) setRevealed(false);
  ui.card.removeAttribute('aria-busy');
  ui.card.classList.remove('is-empty');
  ui.card.dataset.length = sizeFor(question.question);
  ui.question.textContent = question.question;
  ui.answerText.textContent = question.answer;
  setOptional(ui.explanation, question.explanation);
  setOptional(ui.source, question.source && `المصدر: ${question.source}`);
  ui.cardCategory.textContent = categoryNames.get(question.category) ?? '';
  ui.cardDifficulty.textContent = DIFFICULTY_NAMES[question.difficulty] ?? '';
  showIcon(question.category);
  if (changed) {
    ui.face.classList.remove('arrive');
    void ui.face.offsetWidth; // restart the animation
    ui.face.classList.add('arrive');
    if (scrollY > 0) scrollTo({ top: 0 });
  }
  updateControls();
}

/** A card with a message instead of a question, with at most one way out. */
function renderNotice(message, action) {
  shown = null;
  notice = action ?? null;
  setRevealed(false);
  ui.card.removeAttribute('aria-busy');
  ui.card.classList.add('is-empty');
  ui.card.dataset.length = 'medium';
  ui.question.textContent = message;
  ui.cardCategory.textContent = '';
  ui.cardDifficulty.textContent = '';
  updateControls();
  if (action) {
    ui.reveal.textContent = action.label;
    ui.reveal.disabled = false;
  }
}

function updateControls() {
  const favorite = shown ? favorites.includes(shown.id) : false;
  ui.favorite.disabled = !shown;
  ui.favorite.setAttribute('aria-pressed', String(favorite));
  ui.favorite.setAttribute('aria-label', favorite ? 'أزِل من المفضلة' : 'احفظ في المفضلة');
  ui.reveal.disabled = !shown;
  ui.next.disabled = !shown;
  ui.previous.disabled = !deck.hasPrevious(settings);
}

/** Saves at once, after every action. Saves run one at a time, in order. */
function persist() {
  const record = {
    category: settings.category,
    difficulty: settings.difficulty,
    revealed,
    cursor: deck.cursor,
    current: shown,
  };
  const history = [...deck.history];
  const changes = deck.takeChanges();
  saving = saving
    .then(() => storage.saveProgress(record, history, changes))
    .then((ok) => ok || deck.retry(changes));
}

// ---------------------------------------------------------------- Moving

function emptyNotice() {
  if (settings.difficulty !== 'all') {
    return renderNotice('لا توجد أسئلة بهذا المستوى في هذا القسم بعد.', {
      label: 'اعرض جميع المستويات',
      run: () => changeFilters({ difficulty: 'all' }),
    });
  }
  if (settings.category !== 'all') {
    return renderNotice('لا توجد أسئلة في هذا القسم بعد.', {
      label: 'اعرض جميع الحزازير',
      run: () => changeFilters({ category: 'all' }),
    });
  }
  return renderNotice('لم تُضَف أي أسئلة بعد.');
}

function failedNotice() {
  renderNotice('تعذّر تحميل الأسئلة. تحقق من اتصالك بالإنترنت.', {
    label: 'حاول مرة أخرى',
    run: () => start(),
  });
}

async function goNext() {
  if (busy) return;
  busy = true;
  try {
    let question = deck.next(settings, false);
    if (!question) {
      // Nothing new among what has arrived: wait for the rest before repeating.
      const complete = await library.loadAll(settings.category).catch(() => false);
      question = deck.next(settings, true);
      if (!question) return complete ? emptyNotice() : failedNotice();
    }
    render(question, true);
    persist();
  } finally {
    busy = false;
  }
}

function goPrevious() {
  const question = deck.previous(settings);
  if (!question) return;
  render(question, true);
  persist();
}

async function changeFilters(patch) {
  Object.assign(settings, patch);
  syncForm();
  deck.history.splice(deck.cursor + 1);
  persist(); // the choice is kept even if nothing matches it
  if (matches(shown, settings)) updateControls();
  else await goNext();
}

// ---------------------------------------------------------------- Start

async function loadCategoryNames() {
  const { categories } = await library.index();
  categoryNames.clear();
  for (const c of categories) categoryNames.set(c.id, c.name);
  fillCategories();
}

function fillCategories() {
  const options = [['all', 'جميع الحزازير'], ...categoryNames];
  ui.category.replaceChildren(...options.map(([value, name]) => new Option(name, value)));
  if (!categoryNames.has(settings.category)) settings.category = 'all';
  ui.category.value = settings.category;
  syncPicker();
}

function syncPicker() {
  $('picker-icon').setAttribute('href', icon(settings.category));
}

/** Puts the saved session on screen. */
async function restore() {
  const [state, edits] = await Promise.all([storage.loadState(), storage.loadEdits()]);
  session = state.session;
  favorites = state.favorites;
  Object.assign(settings, state.preferences, { category: session.category, difficulty: session.difficulty });
  deck.restore(state.deck);
  deck.add(library.setEdits(edits));
  applyAppearance();
}

async function start() {
  // The last card is saved whole, so it appears before any download.
  const saved = session?.current;
  const edited = saved && deck.byId.get(saved.id);
  if (!shown && saved && saved.id === deck.currentId && matches(edited ?? saved, settings)) {
    render(edited ?? saved);
    setRevealed(session.revealed);
  }

  try {
    await loadCategoryNames();
  } catch {
    if (!shown) failedNotice();
    return;
  }

  // One file is enough to show a card; the others follow in the background.
  const ids = [...categoryNames.keys()];
  const first = settings.category !== 'all' ? settings.category : saved?.category ?? ids[0];
  await library.load(first).catch(() => {});

  if (!shown && deck.currentId && !deck.current()) await library.loadAll().catch(() => {});
  const current = deck.current();
  if (current && matches(current, settings)) {
    const reopening = !shown;
    render(current);
    if (reopening && session?.revealed) setRevealed(true);
    persist();
  } else if (!shown) {
    await goNext();
  }

  const complete = await library.loadAll().catch(() => false);
  // The card from last time may have been removed or edited since.
  if (shown && complete) {
    const latest = deck.current();
    if (latest && matches(latest, settings)) render(latest);
    else await goNext();
    persist();
  }
  updateControls();
}

/** Another tab saved something, or the collection was edited on the admin page. */
async function sync(type) {
  if (type === 'edits') {
    const edits = await storage.loadEdits();
    deck.replace(library.setEdits(edits));
    const current = deck.current();
    if (current && matches(current, settings)) render(current);
    else await goNext();
    persist();
    return;
  }
  const state = await storage.loadState();
  favorites = state.favorites;
  if (type === 'preferences') {
    Object.assign(settings, state.preferences);
    applyAppearance();
    syncForm();
  } else if (type === 'reset') {
    deck.reset();
    deck.takeChanges(); // the other tab has already saved the reset
  } else if (type === 'progress') {
    // Learn what was seen elsewhere, but keep this tab on its own card.
    deck.seen = new Set(state.deck.seen);
    for (const id of deck.history) deck.seen.add(id);
    deck.restoreCycles(state.deck.cycles);
  }
  updateControls();
}

// ---------------------------------------------------------------- Favorites

function favoriteItem(question) {
  const item = document.createElement('li');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = question.question;
  const answer = document.createElement('p');
  answer.className = 'saved-answer';
  answer.textContent = question.answer;
  details.append(summary, answer);
  for (const [text, label] of [[question.explanation, ''], [question.source, 'المصدر: ']]) {
    if (!text) continue;
    const line = document.createElement('p');
    line.className = 'note';
    line.textContent = label + text;
    details.append(line);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'quiet remove';
  remove.textContent = 'إزالة';
  remove.setAttribute('aria-label', `أزِل من المفضلة: ${question.question}`);
  remove.addEventListener('click', () => {
    saveFavorite(question.id, false);
    const sibling = item.nextElementSibling ?? item.previousElementSibling;
    item.remove();
    if (!ui.saved.children.length) showFavoritesNote();
    (sibling?.querySelector('summary') ?? ui.favorites.querySelector('[data-close]')).focus();
    updateControls();
  });
  item.append(details, remove);
  return item;
}

function saveFavorite(id, saved) {
  favorites = favorites.filter((other) => other !== id);
  if (saved) {
    favorites.unshift(id);
    storage.requestPersistence();
  }
  storage.setFavorite(id, saved);
}

function showFavoritesNote() {
  ui.favoritesNote.textContent = 'لا توجد حزازير محفوظة بعد. اضغط على القلب في أي بطاقة لتجدها هنا.';
}

async function openFavorites() {
  ui.saved.replaceChildren();
  ui.favoritesNote.textContent = '';
  ui.favorites.showModal();
  if (!favorites.length) return showFavoritesNote();
  const complete = await library.loadAll().catch(() => false);
  const questions = favorites.map((id) => deck.byId.get(id)).filter(Boolean);
  ui.saved.replaceChildren(...questions.map(favoriteItem));
  if (!complete) ui.favoritesNote.textContent = 'تعذّر تحميل بعض الأسئلة المحفوظة.';
  else if (!questions.length) showFavoritesNote();
}

// ---------------------------------------------------------------- Settings

function applyAppearance() {
  const root = document.documentElement;
  if (settings.mode === 'system') delete root.dataset.mode;
  else root.dataset.mode = settings.mode;
  if (settings.text === 'large') root.dataset.text = 'large';
  else delete root.dataset.text;
  const paper = getComputedStyle(root).getPropertyValue('--theme-color').trim();
  if (paper) document.querySelector('meta[name="theme-color"]').content = paper;
}

function syncForm() {
  for (const name of ['difficulty', 'mode', 'text']) {
    const input = ui.settings.querySelector(`input[name="${name}"][value="${settings[name]}"]`);
    if (input) input.checked = true;
  }
  ui.category.value = settings.category;
  syncPicker();
}

function openSettings() {
  ui.resetConfirm.hidden = true;
  ui.reset.hidden = false;
  ui.resetDone.textContent = '';
  syncForm();
  ui.settings.showModal();
  checkOffline();
}

function closeReset(message = '') {
  ui.resetConfirm.hidden = true;
  ui.reset.hidden = false;
  ui.resetDone.textContent = message;
  ui.reset.focus();
}

// ---------------------------------------------------------------- Offline

/** Says "works offline" only after the service worker has checked every file. */
async function checkOffline() {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return;
  const channel = new MessageChannel();
  channel.port1.onmessage = ({ data }) => {
    ui.offline.hidden = !data.ready;
    ui.offline.textContent = data.ready ? 'حُفظت الحزازير على جهازك، ويمكنك اللعب دون اتصال.' : '';
  };
  worker.postMessage({ type: 'offline-status' }, [channel.port2]);
}

async function registerWorker() {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.register(new URL('../sw.js', import.meta.url));
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;

  const offerUpdate = (worker) => {
    ui.update.hidden = false;
    $('apply-update').onclick = () => worker.postMessage({ type: 'skip-waiting' });
  };

  if (registration.waiting && hadController) offerUpdate(registration.waiting);
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
    });
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
}

// ---------------------------------------------------------------- Events

function reveal() {
  if (notice) return notice.run();
  if (!shown) return;
  setRevealed(!revealed);
  persist();
  ui.card.classList.remove('turn');
  void ui.card.offsetWidth; // restart the animation
  ui.card.classList.add('turn');
}

// Swiping the card, as with a stack of flashcards. Right to left reading, so
// pushing the card to the right moves forward.
const SWIPE = 70;
let drag = null;
let swiped = false;

ui.card.addEventListener('pointerdown', (event) => {
  swiped = false;
  if (!shown || event.pointerType === 'mouse' || event.target.closest('button')) return;
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0 };
});
ui.card.addEventListener('pointermove', (event) => {
  if (event.pointerId !== drag?.id) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (!swiped && (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy))) return;
  swiped = true;
  drag.dx = dx;
  ui.card.classList.remove('turn');
  ui.card.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
});
function endDrag(event) {
  if (event.pointerId !== drag?.id) return;
  const dx = event.type === 'pointerup' ? drag.dx : 0;
  drag = null;
  ui.card.style.transform = '';
  if (dx > SWIPE) goNext();
  else if (dx < -SWIPE) goPrevious();
}
ui.card.addEventListener('pointerup', endDrag);
ui.card.addEventListener('pointercancel', endDrag);

ui.reveal.addEventListener('click', reveal);
ui.card.addEventListener('click', (event) => {
  if (!shown || swiped || event.target.closest('button, a, summary')) return;
  if (!getSelection().isCollapsed) return; // selecting text is not a tap
  reveal();
});
ui.next.addEventListener('click', goNext);
ui.previous.addEventListener('click', goPrevious);
ui.favorite.addEventListener('click', () => {
  if (!shown) return;
  saveFavorite(shown.id, !favorites.includes(shown.id));
  updateControls();
});
ui.category.addEventListener('change', () => changeFilters({ category: ui.category.value }));

$('open-favorites').addEventListener('click', openFavorites);
$('open-settings').addEventListener('click', openSettings);

for (const dialog of [ui.settings, ui.favorites]) {
  dialog.addEventListener('click', (event) => {
    // A click on the dialog box itself is a click on the backdrop.
    if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
  });
}

ui.settings.addEventListener('change', ({ target }) => {
  if (target.name === 'difficulty') {
    changeFilters({ difficulty: target.value });
    return;
  }
  settings[target.name] = target.value;
  applyAppearance();
  storage.savePreferences({ mode: settings.mode, text: settings.text });
});

ui.reset.addEventListener('click', () => {
  ui.reset.hidden = true;
  ui.resetConfirm.hidden = false;
  ui.resetDone.textContent = '';
  $('reset-no').focus();
});
$('reset-no').addEventListener('click', () => closeReset());
$('reset-yes').addEventListener('click', () => {
  deck.reset();
  persist();
  updateControls();
  closeReset('تم مسح السجل.');
});

// Right-to-left reading: the left arrow moves forward.
document.addEventListener('keydown', (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || ui.settings.open || ui.favorites.open) return;
  if (event.target.closest('select, input, textarea')) return;
  if (event.key === 'ArrowLeft' && shown) goNext();
  else if (event.key === 'ArrowRight') goPrevious();
  else if (event.key === ' ' && !event.target.closest('button, summary') && shown) reveal();
  else return;
  event.preventDefault();
});

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAppearance);

await restore();
storage.onOtherTab(sync);
if (matchMedia('(display-mode: standalone)').matches) storage.requestPersistence();
start();
registerWorker().catch(() => {});

# Design

Flashcards on a crimson table: the off-white card asks, then turns dark to
answer. Redesigned with the Hallmark skill (full redesign, app screens, the
crimson and IBM Plex Sans Arabic kept).

## Rules

- **Type:** IBM Plex Sans Arabic only, 400 and 700. Questions 32px and up on phones.
- **Colour:** one hue, crimson. The card page is filled with it; the admin page
  uses it only for the main action and the selection. No gradients or glows.
- **Depth:** one shadow on the card, two blank cards peeking underneath.
- **Card:** heart on top, question in the middle, category and level at the foot.
- **Controls:** one row: round previous (right), reveal pill, round next (left).
  The filled button is always the likely next step.
- **Motion:** a quick half-turn on flip, a short rise for a new card, drag to swipe
  (right is forward). All off under reduced motion.
- **Not here:** eyebrow labels, status dots, decoration, explanatory copy on the
  card page.

## Admin (`/admin/`)

Same type, colour and buttons, laid out as a working table: title and actions,
the Excel template line, search and filters, 50 rows a page, one editor sheet
with a live card preview. A bordered notice says when changes are not published.

Import is one sheet: a drop target, then what will happen (counts, row numbers,
a choice for blank categories and levels) before anything is saved.

All colours, type sizes and spacing are tokens at the top of `styles/main.css`;
light and dark are two sets of the same tokens.

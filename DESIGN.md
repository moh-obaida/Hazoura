# Design

Sleek flashcards. The card is the whole interface: white side asks, crimson side
answers. Designed with the Hallmark skill (custom direction, app screen).

## Rules

- **Type:** IBM Plex Sans Arabic only, 400 and 700. Questions 32px and up on phones.
- **Colour:** cool near-white page, white card, ink controls. Crimson
  (`--color-accent`) is for the answer side, favorites and focus.
- **Depth:** one soft shadow on the card, one blank card peeking underneath.
- **Controls:** one row: round previous (right), reveal pill, round next (left).
  The filled button is always the likely next step.
- **Motion:** a quick half-turn on flip, a short rise for a new card, drag to swipe
  (right is forward). All off under reduced motion.
- **Not here:** gradients as decoration, ornament, frames, badges, counters,
  nav bars, explanatory copy.

## Admin (`/admin/`)

Same type, colours and buttons, laid out as a working list: count and three
actions, search and filters, 50 rows a page, one editor sheet with a live card
preview. A tinted bar says when changes are not published yet.

All colours, type sizes and spacing are tokens at the top of `styles/main.css`;
light and dark are two sets of the same tokens.

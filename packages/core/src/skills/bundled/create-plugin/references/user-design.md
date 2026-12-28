# Follow a design from the user

The page must look like the design, not like a page inspired by it.

1. **Read all of it.** Read the whole source, also the script at the end: it holds the states, the colors of each state, and the functions that draw shapes. With only a picture, look at it part by part. If you cannot open the picture or link, say so and ask for the HTML or a description; do not guess.
2. **Copy, do not redraw.** Scaffold the layout with the closest data and keep its actions and dialog. Then move the design's markup, styles, SVG code, and shape functions into `src/ui.jsx` and `src/ui.css` with the same values: sizes, spacing, colors, `letter-spacing`, `viewBox`, paths. Change only what connects it to data: text, handlers, and state. Put the colors in custom properties in the plugin scope.
   - Copy the rules in its script too: the limits between shades, the color of each inactive item, and what shows only on some records.
   - Replace what fits only its sample, such as the blank cells before day 1 of the sample month.
   - Nakama sets a font and letter spacing on `h1` to `h4`. Set `font-family` and `letter-spacing` on every heading, `inherit` when the design sets none.
3. **Fonts.** The design's font link does not load in a plugin. Put its Google Fonts inside the plugin with `scripts/add-fonts.mjs` and the two lines it prints. Load no other file from the network. For any other font, name it first in `font-family`, then the closest system font.
4. **Add nothing.** No badge, icon, menu, column, or button that the design does not show, and no header button when the design has its own. If an action has no place in the design, such as changing a budget, add one small text button in the design's own style. Edit and delete go in the dialog that opens from the record's name.
5. **Every number comes from saved records**, never from the design's sample data. Text inside a drawing, such as the value on a banknote, stays as drawn. A page that shows one month counts only that month in its totals, shares, biggest day, and balances. A running balance starts at the oldest record of the month.
6. **States.** Build every state the source has. A control that only switches sample states becomes an indicator set from the data. If the design shows one look, use it in light and dark mode.
7. **Fit the host.** The host shows the page title. To fill the page, use `&:has(> .your-page) { padding: 0 }` in the plugin scope. It must work at 360px wide: let columns wrap, and let only a wide table scroll. Keep labels, focus outlines, and keyboard use.
8. **Check once, by reading.** Go through the design from top to bottom and compare each part with your code: is it there, with the same values, and is there anything extra? Fix that, build with `--design`, and submit.

In the report, name what still differs from the design.

# The look of the dashboard

Calm and exact: white ground, thin lines, one typeface, and the pictures bring the color. `server/packages/dashboard/styles.css` holds every value, and `src/components/ui` holds every control. `src/look.test.ts` fails when a screen goes around them.

## Colors

| Token | Light | Dark | For |
| --- | --- | --- | --- |
| `background` | `#ffffff` | `#111214` | The page and everything on it |
| `muted` | `#f4f5f7` | `#1c1e21` | Search, badges, the chosen row, the ground behind a picture |
| `border` | `#e7e9ec` | `#282b30` | Every line |
| `foreground` | `#15171a` | `#ececee` | Text and icons |
| `secondary-foreground` | `#4a505a` | `#b3b7be` | Second text, labels |
| `muted-foreground` | `#666c78` | `#8d929b` | Quiet facts: times, counts, sizes |
| `primary` | `#15171a` | `#ececee` | The one main button of a screen |
| `here` | `#ff1a1a` | `#ff1a1a` | The red of the logo: "you are here" |

On a picture, three values are the same in both themes: `outline` (white) with `outline-edge` and `outline-glow` (dark) for the outline of a finding, and `dim` for the picture around the chosen one.

Red never means "wrong". **Failed** and **Needs review** have an icon and a word. Text has a contrast of at least 4.5 to 1. The dark values are ready, but nothing turns them on yet.

## Type, space, corners, icons

- Inter, bundled with the dashboard, in 400, 500 and 600. Only JSON uses the monospace font of the system.
- 12 px badges, 13 px controls and facts, 14 px text, 16 px dialog titles, 20 px page titles. Fields are 16 px on a phone, so iOS does not zoom.
- Steps of 4 px. The page has 40 px at the sides, 16 px on a phone. Controls are 32 px high, the top bar 56 px.
- Corners are 4 px for badges, 6 px for controls, 8 px for cards, pictures and dialogs.
- Lucide icons, 16 px with a 1.5 px line.
- Only things that float have a shadow: menus, dialogs, toasts and the chat.

## Findings on a picture

- `finding-outline` is a thin white line with a dark edge. The white carries it on dark and busy pictures, the edge on white paper.
- At rest, only what the answer was decided from has an outline. The chosen finding is alone, and the rest of the picture is dim.
- A label never covers an outlined area and never leaves the picture. At rest, plain text has no label, because the picture already says it. Without room for all labels, none is shown at rest.

## Rules for a screen

1. One dark button. All others have an outline, or nothing until the pointer is on them.
2. Lines before boxes. No box in a box, no gradient, no glass.
3. Short words. The title says where you are; no sentence explains the screen.
4. The keyboard reaches everything, and the focus ring stays visible.
5. Motion is short, and off for people who ask for less.
6. Need something new? Add it to `styles.css` or `components/ui` first, and delete what it replaces.

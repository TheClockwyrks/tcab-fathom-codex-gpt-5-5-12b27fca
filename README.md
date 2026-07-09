# Fathom

Fathom is a browser-only bioluminescent deep-sea maze chase. You pilot the glowing forager through a dark trench, eat plankton, reveal corridors with line-of-sight light and corridor-flooding sonar, and avoid three predators that hunt by light, sound, and flare.

## Install

```bash
npm ci
```

## Development

```bash
npm run dev
```

Open the local URL Vite prints.

## Production Build

```bash
npm run build
```

The static site is written to `dist/` and uses relative asset paths so it can be served from any sub-path.

## Controls

- Move: arrow keys or `W` `A` `S` `D`
- Sonar pulse: `Space`
- Ink: `Shift`
- Pause: `Esc` or `P`
- Menus: `Up`/`Down` or `W`/`S`, confirm with `Enter` or `Space`, back with `Esc`

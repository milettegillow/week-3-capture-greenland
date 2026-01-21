# CAPTURE ~~ICELAND~~ GREENLAND

A hex-based strategy game built with Vite, React, TypeScript, and Phaser 3.

## Local Development

1. Install dependencies:
   ```bash
   npm install
   ```

2. Start the development server:
   ```bash
   npm run dev
   ```

3. Open your browser to the URL shown in the terminal (typically `http://localhost:5173/week-3/`)

## Building for Production

```bash
npm run build
```

The built files will be in the `dist/` directory.

## Important: Vercel Rewrite Configuration

This app is served behind a Vercel rewrite at `/week-3/`. The Vite base path is configured as `/week-3/` in `vite.config.ts`.

### Vercel Configuration

Add this rewrite rule to your main site's `vercel.json`:

```json
{
  "rewrites": [
    {
      "source": "/week-3/:path*",
      "destination": "https://your-deployment-url.vercel.app/week-3/:path*"
    }
  ]
}
```

Or if using a monorepo structure, you might use:

```json
{
  "rewrites": [
    {
      "source": "/week-3/:path*",
      "destination": "/week-3-capture-greenland/:path*"
    }
  ]
}
```

**Note:** All asset paths (images, scripts, etc.) are automatically prefixed with `/week-3/` thanks to the Vite base configuration, so they will work correctly when served from the subpath.

## Project Structure

- `src/game/` - Game rules and state management
- `src/phaser/` - Phaser game scenes and configuration
- `src/ui/` - React UI components
- `src/App.tsx` - Main React component that mounts Phaser
- `src/main.tsx` - React entry point

## Features

- Pointy-top hex grid using axial coordinates (q, r)
- Clickable hexagons with hover effects
- Turn-based system with turn counter
- Clean component unmounting (no memory leaks)
- No external assets - all graphics rendered with Phaser Graphics API

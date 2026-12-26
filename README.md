# Folio

<p align="center"><em>Messy lecture photos in. One clean PDF out.</em></p>

![Folio workspace with four lecture photos straightened and cleaned: notebook notes, a chalkboard, and two whiteboards, ready to download as one PDF](docs/screenshot.png)

## Overview

**Folio** is a browser tool for students who photograph whiteboards, chalkboards and handwritten notes during lectures. Those photos are often tilted, taken from the side, badly lit, and saved as separate large image files. Turning them into something readable usually means opening a crop app, then a filter app, then a PDF app.

Folio does the whole job in one step:

1. **Drop** one or many lecture photos.
2. Folio **finds each page or board**, fixes the perspective so a tilted photo comes out straight, and **cleans up the contrast**.
3. Check the pages, then **download one compressed PDF**.

Folio opens on a landing page with features, a 3-step guide and an FAQ. The **Open Folio**, **Make a PDF** and **Try sample photos** buttons open the workspace, and clicking the logo in the workspace goes back to the landing page.

Folio is a static site. All image processing and PDF writing happens inside the browser tab. There is no login, no server and no upload: your photos never leave your device.

## Features

- **Multiple photos at once** by drag-and-drop (anywhere on the page) or the file picker. Works with JPG, PNG and WebP, and respects the EXIF orientation of phone photos.
- **Try sample photos** loads four sample lecture photos (a notebook page, a chalkboard and two whiteboards) in a mixed-up order, so you can try the tool in one click.
- **Automatic page detection**: Folio looks for the outline of the page or board and finds its four corners.
- **Perspective correction**: the detected area is warped into a straight rectangle, so photos taken from the side come out square.
- **Adjust corners**: switch to the corner view and drag the four handles. A magnifier shows the exact spot under your finger or pointer. You can also run detection again or use the full photo.
- **Cleanup modes** for each page:
  - **Whiteboard**: evens out light and shadows and keeps marker colours.
  - **Notes**: stronger contrast for pen or pencil on paper.
  - **Chalkboard**: turns chalk on a dark board into dark writing on a white page.
  - **Colour**: light cleanup that keeps the photo colours.
  - **Original**: straighten only.
- **Auto mode choice**: dark boards get Chalkboard mode, wide light boards get Whiteboard mode and tall pages get Notes mode. You can change the mode for any page, or apply one mode to all pages.
- **Cleanup strength** slider for each page.
- **Reorder pages** by dragging the thumbnails, or with the arrow buttons on each thumbnail.
- **Rotate** a page left or right, and **remove** pages you do not need.
- **File size**: High, Balanced or Small file. An estimated PDF size is shown before download.
- **Page size**: A4, Letter, or Fit page (each PDF page takes the shape of its image). Landscape boards are placed on landscape pages.
- **Grayscale** option for smaller files.
- **Custom file name** for the downloaded PDF.
- Responsive layout for desktop and mobile.

## How it works

1. Each photo is decoded in the browser and scaled down if it is very large.
2. **Page detection** runs on a small copy of the photo. Folio builds a few masks (bright and low-saturation areas for paper and whiteboards, bright areas, and dark areas for chalkboards), cleans them up, and takes the largest connected shape. The convex hull of that shape is reduced to the four corners that form the largest quadrilateral.
3. **Edge refinement**: a Hough transform finds straight lines in the photo. Each side of the detected quadrilateral is matched to nearby lines, and the combination whose sides sit best on real edges is used. This helps when the page blends into a wall or floor of a similar colour.
4. **Perspective correction**: a homography maps the four corners to a rectangle, and each output pixel is sampled with bilinear interpolation.
5. **Cleanup**: Folio estimates the background brightness of the page with a large local filter, divides the lighting out so shadows disappear, then stretches the contrast. For chalkboards it measures how much brighter each pixel is than the dark board and turns that into dark ink on white.
6. **PDF**: each cleaned page is encoded as a JPEG at the chosen quality and size, then written into a PDF as an image page. The PDF writer is a small module in this project, so there is no PDF library to download.

## Tech stack

| Area | Tools |
| --- | --- |
| Markup | Semantic HTML5 with ARIA roles for radio groups |
| Styling | Hand-written CSS with custom properties, grid and media queries |
| Scripting | Vanilla JavaScript (ES modules), no UI framework |
| Image processing | Canvas 2D, with page detection, perspective warp and cleanup written from scratch |
| PDF | Small built-in PDF writer that embeds JPEG pages |
| Fonts | Self-hosted with [Fontsource](https://fontsource.org/): Fraunces Variable and Inter Variable |
| Build tool | [Vite](https://vite.dev/) 8 |

## Project structure

```
folio/
├── docs/
│   └── screenshot.png            # README screenshot
├── public/
│   ├── favicon.svg               # Folio mark (a page with a folded corner)
│   ├── favicon-32.png            # 32x32 PNG icon
│   ├── favicon.png               # 64x64 PNG icon
│   ├── apple-touch-icon.png      # 180x180 icon for iOS home screens
│   ├── icon-192.png              # 192x192 app icon
│   ├── icon-512.png              # 512x512 app icon
│   ├── manifest.webmanifest      # Web app manifest
│   ├── og-image.png              # 1200x630 social share image
│   ├── preview-clean.jpg         # Cleaned sample page shown on the landing page
│   └── samples/                  # Four sample lecture photos
├── src/
│   ├── main.js                   # App state, workspace, page list, corner editor and export
│   ├── scan.js                   # Page detection, perspective correction and cleanup modes
│   ├── pdf.js                    # PDF writer
│   └── styles.css                # All styles and responsive rules
├── index.html                    # Landing page, workspace markup and meta tags
├── vite.config.js                # Vite config (relative base path)
├── package.json
├── package-lock.json
├── LICENSE
└── README.md
```

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org/) **20.19+ or 22.12+** (required by Vite 8)
- npm (bundled with Node.js)
- Git

### Installation

```bash
git clone https://github.com/Crypto001-ai/folio.git
cd folio
npm install
```

### Development

```bash
npm run dev
```

Open the local URL printed in the terminal (by default http://127.0.0.1:5173).

### Production build

```bash
npm run build     # outputs the static site to dist/
npm run preview   # serves dist/ locally to check the build
```

## Deployment

The Vite config sets `base: "./"`, so the built files in `dist/` use relative paths and work from a domain root or any subfolder.

### Vercel

1. Import this repository into Vercel.
2. Vercel detects **Vite** automatically. Keep these settings:
   - **Framework Preset:** Vite
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Click **Deploy**.

### Other static hosts

Run `npm run build` and upload the **contents** of the `dist/` folder (not the folder itself) to your host, for example Netlify, GitHub Pages or a `public_html` directory. No server-side code and no special headers are needed.

## Tips for good results

- Include all four corners of the page or board in the photo.
- If the edges are hard to see, use **Adjust corners** and drag the handles onto the corners.
- Use **Small file** when a portal has a strict upload limit.

## Privacy

Everything runs locally in your browser. Photos are read from your device, processed in the tab and saved back as a PDF download. They are never uploaded anywhere.

## Browser support

Current versions of Chrome, Edge, Firefox and Safari. HEIC photos from some phones cannot be opened by every browser; export or share them as JPG first.

## Credits

- **Fonts** (via Fontsource): [Fraunces](https://fonts.google.com/specimen/Fraunces) and [Inter](https://fonts.google.com/specimen/Inter), both under the SIL Open Font License.
- **Sample photos:** lecture photos made for this project.
- **Build tool:** [Vite](https://vite.dev/).

## License

The source code is released under the [MIT License](LICENSE). The font files keep their own license.

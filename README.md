![Gemini Super Power: a zone drawn on a portrait, where only the glasses are generated](readme-images/banner.jpg)

# Gemini Super Power

**A fast desktop photo retouching studio for Google's Nano Banana models.** Draw a zone, describe the change, and only that zone is generated. The rest of your photo keeps its original pixels, up to 8K.

[![Download for Windows](https://img.shields.io/badge/Download_for_Windows-facc15?style=for-the-badge)](https://github.com/zerr0o/gemini-super-power/releases/latest)

[![Latest release](https://img.shields.io/github/v/release/zerr0o/gemini-super-power?label=release&color=facc15)](https://github.com/zerr0o/gemini-super-power/releases/latest)
![Windows 10 and 11](https://img.shields.io/badge/Windows-10_%7C_11-333333)
![Works with Nano Banana 3](https://img.shields.io/badge/Google-Nano_Banana_3-333333)
[![License: CC BY-NC 4.0](https://img.shields.io/badge/license-CC_BY--NC_4.0-333333)](LICENSE)

https://github.com/user-attachments/assets/c03f60c4-fd63-442b-acd6-5c0499243b7d

## Retouch a zone, keep the photo

![A zone drawn around the eyes of a portrait, with the fade of the automatic mask](readme-images/draw-a-zone.jpg)

Sending a whole photo to an AI model means getting a whole new photo back: skin, fabric and background all shift a little. Here, the model only returns the zone you drew, and the app blends it into the original.

- **Auto mask** fades the edges of the zone into the photo. The dashed line shows the part that is replaced completely.
- **The mask stays editable.** Paint with a brush to hide or reveal any part, with undo and redo.
- **Retry** brings back the zone, the references, the prompt and the settings of any image, so you only change the words.

## Pixel density under control

Image models return a fixed number of pixels. Spread them over a large photo and it turns soft. Concentrate them on a zone and the retouch is as sharp as the photo around it.

Here is what that means for a 45-megapixel photo (8256 × 5504):

| You generate | Google returns | Pixel density | Output tokens |
|---|---:|---:|---:|
| The whole photo in 4K | 4992 × 3328 | 0.60×, softer everywhere | 3,780 |
| The whole photo in 8K | 9984 × 6656 | 1.21×, but every pixel is replaced | 11,340 |
| **A 1900 px zone in 2K** | 2048 × 2048 | **1.08×, only where you retouched** | **1,680** |

Sizes and tokens are [Google's figures for Nano Banana 3](https://aistudio.google.com/docs/image-generation).

![Pixel density heatmap: red where a retouch has too few pixels, green where it has more than the photo](readme-images/pixel-density.jpg)

The **Pixel Density** heatmap shows it on your image. In this example, the sweater was generated too small and appears in red, while the glasses have pixels to spare and appear in green. **Auto** resolution avoids the red: it asks for the smallest size that covers your zone.

## Fast on 45-megapixel photos

Measured in version 1.0.1 on a 45-megapixel photo with 12 versions:

| Action | Result |
|---|---:|
| Open the project | 10 ms to the first image, 2.1 s to full sharpness |
| Move from one version to another | 33 ms |
| Zoom from 100% to 400% | 60 fps |
| Drag the before/after comparison | 60 fps |
| Paint a mask | 60 fps |
| Export the full-size PNG | 3.8 s |
| Export a PSD with 12 layers (562 MB) | 4.3 s |

<sub>Median of three runs on a Core i9-13900KF, 64 GB of memory, a GeForce RTX 5080 and a 60 Hz screen. No frame took longer than 18 ms. Generation time depends on Google.</sub>

Images stay on disk until they are needed, previews are drawn in the background, and a retouch is stored as its zone instead of a full copy of the photo.

## Upscaling and transparency with Nano Banana 3

![A beanie cut out on a transparency grid, with the menu to upscale it to 2K, 4K or 8K](readme-images/upscale-transparency.jpg)

- **Upscale to 2K, 4K or 8K** from the title bar. Nano Banana 3 keeps the composition and adds detail. Everything you retouch afterwards uses the new size, so you can explore in 2K and enlarge only the image you keep.
- **Generate on a transparent background** for logos, products and cut-outs.
- **Transparency is kept from end to end:** in previews, retouched zones, masks, PNG and PSD files.

## Every version, one key away

| Hold `A` to walk through your versions | Slide between before and after |
|---|---|
| ![The branch of versions listed next to the image, with the prompt of each step](readme-images/versions.jpg) | ![The original portrait on the left and the retouched one on the right](readme-images/compare.jpg) |

Each generation becomes a new version, with its prompt beside it, and the earlier ones stay. Go back to any step, try something else from there, and compare it with the step before or with the original.

## Also in the app

- **Layered PSD export** with one Photoshop layer and mask per retouch, plus PNG and a folder of separate layers
- **Up to 14 reference images**. Heavy ones are reduced for the upload only
- **Up to 4 variations** per generation
- **Prompt history** across all your projects, with search and favorites
- **Project files** to back up a project or move it to another computer
- **Every Nano Banana model** available to your key: 3, 2.1, 2, 2 Lite and Pro. The list comes from Google, so new models appear on their own
- **Search Grounding** to let the model look up real information
- **Automatic updates**

## Get started

1. [Download the installer](https://github.com/zerr0o/gemini-super-power/releases/latest) for Windows 10 or 11 (64-bit).
2. Create an API key in [Google AI Studio](https://aistudio.google.com/app/api-keys), and paste it in the app under **Settings**.
3. Open an image, draw a zone, describe the change, and click **Generate Art**.

The installer is not signed yet, so Windows may show a SmartScreen warning. Choose **More info**, then **Run anyway**.

### Shortcuts

| Keys | Action |
|---|---|
| Hold `A` | Show the versions |
| `↑` `↓` / `←` `→` while holding `A` | Change step / variation |
| `Space` while holding `A` | Open the version shown |
| `P` / `L` | Prompt Engine / Layer Mask |
| `X` | Switch the brush between Hide and Reveal |
| `Z` | Show the mask or the image |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo a brush stroke |
| Mouse wheel / `Ctrl`+drag | Zoom / pan |

### Privacy and cost

Projects and your API key are stored on your computer. Images are sent straight to Google, and only when you generate or upscale. The key is never included in a project file.

The app is free for non-commercial use. Google bills the images you generate to your own key.

## Development

```bash
npm install
npm run dev
```

Built with Electron, Vue 3, TypeScript, Pinia, Tailwind CSS and Vite. Tests, builds, releases and project data are covered in the [development guide](docs/DEVELOPMENT.md).

Found a bug or missing something? [Open an issue](https://github.com/zerr0o/gemini-super-power/issues). If the app saves you time, a star helps other people find it.

## License

[CC BY-NC 4.0](LICENSE): you can use, share and adapt it for non-commercial purposes, with credit.

Gemini Super Power is an independent project. It is not affiliated with or endorsed by Google. Gemini and Nano Banana are Google products.

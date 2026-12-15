# Image pipeline

Each image that goes to a model goes through one function: `imageFitter` in
`src/backend/agent/image-fit.ts`. The limit table is `IMAGE_LIMITS` in
`src/backend/agent/image-limits.ts`.

## What the fit function does

1. It reads the format from the file content, not from the file name. It accepts PNG, JPEG, GIF, WebP, HEIC,
   HEIF and AVIF.
2. It refuses an image with more than 120 million pixels.
3. It sends the original bytes only when the target accepts the format, the image is not animated, the EXIF
   orientation is 1, and the image is in the edge and byte limits of the target.
4. In all other cases it converts the image. On macOS it uses `/usr/bin/sips` through `execFile`, with a
   30-second deadline, in a temporary folder that it always removes. On other systems it uses the Electron
   image decoder, which can open only PNG and JPEG.
5. A conversion always turns the image upright from its EXIF orientation. It removes EXIF, XMP, GPS, IPTC and
   text metadata from the new file.
6. An animated GIF or WebP becomes its first frame.
7. If the copy is too large, it makes the copy smaller and lowers the JPEG quality, up to 5 times.

A missing, empty, broken or too-large image does not stop the turn. The bot gets a short text in place of
the image, and the chat shows the same text as a warning.

## Limits per target

| Target | Formats sent | Long edge | Bytes per image | Source |
| --- | --- | --- | --- | --- |
| Claude | JPEG, PNG, GIF, WebP | 1568 | 3,500,000 | [Claude vision][claude] |
| Codex | JPEG, PNG, GIF, WebP | 2048 | 10,000,000 | [OpenAI images and vision][openai] |
| Antigravity | JPEG, PNG, WebP | 3072 | 7,000,000 | [Gemini image understanding][gemini] |
| OpenCode, other ACP agents, Pi | JPEG, PNG, GIF, WebP | 1568 | 3,500,000 | Lowest of the above |
| Ollama | JPEG, PNG | 1568 | 5,000,000 | [Ollama API][ollama] |
| `marion.read_image` | JPEG, PNG | 2048 | 3,000,000 | Any provider can read the result |

Why these values:

- Claude: the documented formats are JPEG, PNG, GIF and WebP. For animated GIF, only the first frame is used.
  The limit is 10 MB base64 on the Claude API and 5 MB base64 on Bedrock. 3,500,000 bytes is less than 5 MB
  after base64. The standard tier makes the long edge 1568 pixels, so a larger image only costs time.
- Codex: OpenAI documents PNG, JPEG, WebP and non-animated GIF, and a payload of up to 512 MB per request.
  The `high` detail level uses 2048 pixels.
- Antigravity: Gemini documents PNG, JPEG, WebP, HEIC and HEIF, and a 20 MB limit for inline data in one
  request. Marion Agent converts HEIC and HEIF, because the ACP agent can reject them. Gemini documents no
  edge limit; 3072 is the Marion Agent choice.
- OpenCode, other ACP agents and Pi can send the image to Claude, OpenAI or Gemini models, so they use the
  lowest limits of these providers.
- Ollama documents base64 images, with no format list and no size limit. Marion Agent sends only PNG and
  JPEG, and the edge and byte values are the Marion Agent choice.

## Check

`bun scripts/image-pipeline-e2e.ts` makes real fixtures with `sips` at run time (the WebP fixture is written
byte by byte, because `sips` cannot write WebP), fits each one for each
target, checks the pixels of turned photos, and drives the Claude, Codex, ACP, Pi and Ollama clients with
stand-in providers. It writes `.marion-build/image-pipeline-e2e/report.json`. It needs macOS.

[claude]: https://platform.claude.com/docs/en/build-with-claude/vision
[openai]: https://developers.openai.com/api/docs/guides/images-vision
[gemini]: https://aistudio.google.com/docs/image-understanding
[ollama]: https://github.com/ollama/ollama/blob/main/docs/api.md

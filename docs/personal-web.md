# Marion on iPhone (personal web app)

The Mac app serves a phone web app. You open it on your iPhone through Tailscale, add it to the Home
Screen, and talk to your agents hands-free, for example in the car. The chats stay on the Mac. The
phone and the Mac use the same agents, threads and messages, so a chat that you start on one shows
on the other at once.

## Why Tailscale

- The Mac database is the source of truth. A cloud database such as Supabase would be a second copy
  that must stay in sync. Tailscale does not store data: it only connects the iPhone to the Mac.
- Only your own devices can open the app. Tailscale gives the Mac a private HTTPS address. Safari
  lets a page use the microphone only on HTTPS.
- It works on cellular data. You do not open a port on your router.

## Set up the Mac (one time)

1. Install Tailscale on the Mac (<https://tailscale.com/download>) and sign in.
2. Open the Tailscale admin console > DNS. Turn on **MagicDNS** and **HTTPS Certificates**.
3. Open the Mac app and sign in, so that the Mac hosts your agents.
4. Open Terminal and run:

   ```sh
   tailscale serve --bg 47917
   ```

   With the Mac App Store version of Tailscale, use
   `/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg 47917`.
   The command prints the address of the app, for example `https://studio-mac.tail1234.ts.net`.
   The setting stays after a restart.
5. Keep the Mac awake while you drive: System Settings > Battery (or Energy) > turn on **Prevent
   automatic sleeping when the display is off**, or keep it connected to power.

## Set up the iPhone (one time)

1. Install Tailscale from the App Store. Sign in with the same account and turn on the VPN. In the
   Tailscale settings, turn on **VPN On Demand** so that it stays on.
2. In Safari, open the address from step 4, for example `https://studio-mac.tail1234.ts.net`.
3. Tap **Connect**. The Mac shows "Connect iPhone to this computer?" with a code. Make sure that the
   phone shows the same code, then click **Allow** on the Mac.
4. In Safari, tap **Share** > **Add to Home Screen**. Marion then opens full screen, like an app.
5. The first time that you use voice, allow the microphone and speech recognition.

## Use it in the car

1. Put the phone in its mount and open Marion.
2. Open an agent and tap the waveform button at the top of the chat.
3. Speak. Marion sends what you say to the agent, waits for the reply and reads it aloud. Then it
   listens again.
   - Tap the circle while Marion speaks to stop the reply and talk.
   - Tap the circle while it listens to pause. Tap again to continue.
   - After three turns with no speech, it pauses.
   - Tap **End** to stop.
4. The screen stays on while voice is open. If iOS locks the phone, open Marion again and tap the
   circle.

The reply comes out of the car speakers when the phone uses CarPlay or Bluetooth audio.

### Speech recognition

Marion uses the speech recognition of Safari. If iOS refuses it in the Home Screen app, Marion records
your question and the Mac transcribes it. For this fallback, set up a voice model on the Mac in
Settings > Voice (a model on the Mac, or Groq with your key).

## Test with Xcode

The iOS Simulator uses the network of the Mac, so it can open the app without Tailscale:

1. Open the Mac app.
2. In Xcode, select **Open Developer Tool** > **Simulator**, and start an iPhone.
3. In Safari in the Simulator, open `http://127.0.0.1:47917`.

You can test the pairing, the agent list, chats, threads and channels in the Simulator. The Simulator
does not always give speech recognition; test voice on the real iPhone.

## Development

- `bun run build:phone` builds the phone app into `apps/browser-extension/dist-phone`. `bun run build`
  also builds it, and the packaged Mac app contains it in `Resources/personal-web`.
- In development (`bun run dev`), run `bun run build:phone` once. The gateway serves the folder
  directly.
- `bun run test:personal-web` runs the end-to-end test: a real host with a fake Codex, the gateway, and
  the phone app in an emulated iPhone. It writes `.openbot-build/personal-web-e2e/report.json` and
  screenshots. Pass `--browser-executable=<path>` to use another Chromium.
- `OPENBOT_PERSONAL_WEB_PORT` changes the port. `OPENBOT_PERSONAL_WEB=0` turns the gateway off.

## How it works

- `src/main/personal-web-gateway.ts` listens on `127.0.0.1:47917` only. It serves the phone app and
  forwards `/v1/*` requests and the `/v1/events` socket to the local Team API. It opens an owner
  session of the Team API for each paired phone, as the Apple Watch relay does.
- The gateway runs the same body and event codecs as the WebRTC host peer
  (`src/main/team-forwarded-codec.ts`). The phone runs the codecs of the WebRTC client
  (`packages/team-client/src/forwarded-client-codec.ts`). Thus the phone gets the same data as the
  web client and the phone app get over WebRTC.
- The phone app is a second build of the browser extension (`apps/browser-extension/phone.html`,
  `src/phone/`). It uses the same home, chat, channel, agent settings and new-agent screens.

### Security

- The gateway accepts only `127.0.0.1`, `localhost` and `*.ts.net` host names, so a web page cannot
  reach it with DNS rebinding. It refuses requests from another origin.
- A phone must pair once. The Mac shows a dialog with a 6-digit code, and you must click **Allow**.
  The phone then keeps a random 32-byte token. The Mac keeps only its SHA-256 hash, in
  `openbot-personal-web-devices-v1.json` in the app data folder (mode 600). Delete this file to
  disconnect all phones.
- **Sign out** in the phone menu disconnects the phone and deletes its token on the Mac.
- The gateway logs no tokens and no message text.

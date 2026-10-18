# CART ASR

A small, browser-only accessibility app for sending custom ASR captions to a Microsoft Teams CART meeting.

## Use

Open `index.html` from an HTTPS site (or `http://localhost`), enter the HF token and CART URL, then select **Start microphone**. The custom Hugging Face endpoint is hardcoded in `app.js`.

The app converts speech turns to 16 kHz mono WAV, sends them to the Hugging Face endpoint, and submits returned text to CART. Credentials remain in memory only. CART submissions use `no-cors`, so they are fire-and-forget and not retried.

## Local preview

Run a static server in this folder, for example:

```sh
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

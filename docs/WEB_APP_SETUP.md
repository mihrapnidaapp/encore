# Encore Web App: Setup

Encore Web is the Encore player as a web app. It runs in Safari, so it needs no
Sideloadly and no re-signing every 7 days. YouTube downloads go through a small
download server in the cloud.

## 1. Install the web app on the iPhone

1. Open **https://mihrapnidaapp.github.io/encore/** in **Safari**.
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. Open Encore from the Home Screen icon (not from Safari).
   This matters: iPhone keeps the files of Home Screen apps, but may delete the
   files of normal websites after some days without use.

## 2. Set up the download server (once)

The server runs yt-dlp. It uses the free plan of Render (render.com).

1. Go to **https://render.com** and sign in with **GitHub** (account `mihrapnidaapp`).
2. Choose **New** → **Blueprint**.
3. Pick the repository **mihrapnidaapp/encore** and tap **Apply**.
   Render reads `render.yaml` and builds the server. The first build takes about 5 minutes.
4. Open the service **encore-server**:
   - Copy its address at the top (for example `https://encore-server-xxxx.onrender.com`).
   - Open **Environment** and copy the value of **ENCORE_KEY**.
5. In Encore, open **Settings** → **Download Server**:
   - Paste the address into **Address** and the key into **Key**.
   - Tap **Test Connection**. It should say "OK".

Notes about the free plan:
- The server sleeps after 15 minutes without use. The first request after that
  takes about a minute. Encore shows "Waking up the server…".
- Finished files stay on the server for one hour, then they are deleted.

## 3. If YouTube asks the server to sign in

Cloud servers are sometimes asked to "confirm you're not a bot". The error in
Encore then says that YouTube asked the server to sign in. To fix it, give the
server your YouTube cookies:

1. On a computer, sign in to youtube.com in Chrome.
2. Install the extension **Get cookies.txt LOCALLY** and export the cookies for
   youtube.com (Netscape format).
3. In Render, open **encore-server** → **Environment** → **YT_COOKIES**, paste the
   whole text of the file and save. Render restarts the server.

The cookies give access to your YouTube account. Keep them private, and never put
them in the repository (it is public).

## 4. Move the library from the iPhone app

1. In Encore Web tap **Library** → **+** → **Import Files…**.
2. Go to **On My iPhone › Encore › Media**, tap **Select**, select all files and tap **Open**.

Song titles, artists and covers come from the files' tags. Covers that are missing
are found online. Playlists, play counts and lyrics typed in the iPhone app are not
moved.

## What works differently from the iPhone app

| Feature | Web app |
|---|---|
| Volume slider | Not available on iPhone (Safari does not allow it). Use the side buttons. |
| Equalizer and crossfade | Work, but use Safari's audio engine. If music stops when the screen locks, turn them off. |
| Lock screen, Control Center, car | Work (cover, title, play/pause, next, previous, seek). |
| Video in the background | Use Picture in Picture (the button under the video). |
| YouTube downloads | Through the download server. Keep Encore open while the file comes to the phone. |
| Browse YouTube inside the app | Not possible. Tap **Open YouTube**, copy the link, come back and tap **Paste**. |
| Files app | Files are stored inside the web app. Use **Share File** to save a copy to Files. |

## For updates (developer note)

- Run `python tools/web_version.py <version>` before each web release, then push to `main`.
- `.github/workflows/pages.yml` publishes the `web/` folder.
- Render rebuilds the server automatically when `server/` changes on `main`.

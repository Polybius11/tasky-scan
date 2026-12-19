# Tasky Scan (phone / iPad)

Tasky Scan is the phone and iPad companion to the **Barcode scanner** tool in Tasky lite. It uses the same scan files: a
job started on the computer can be scanned on phones and merged back, in any order.

- No logins, no accounts, no server. The only network use: the app's own files (website version) and the Eclypse on the local
  network (online / offline check, database export and import). It loads nothing else from the internet (no CDN).
- After the first visit, every file is kept on the phone, so it works with no signal.
- Scans are saved on the phone as you go, so closing the app loses nothing.
- The punch list web page lets the contractor mark devices **Fixed** with a note and send back a small fixes file
  (`.json`). Open it in Tasky Scan: each device shows the fix until the next Eclypse check confirms it.
- Device names, models, tags and rooms are shown exactly as they are on the drawing. The buttons and messages can be
  English or Spanish (EN / ES on the start screen).

## What is in this folder

| File | What it is |
|---|---|
| `index.html` | The whole app |
| `manifest.webmanifest`, `icons/` | Its name and icons for "Add to Home Screen" |
| `sw.js` | Keeps the files on the phone for offline use. Its `VERSION` changes by itself when the files change. |
| `scanjob.js`, `riser.js`, `punchxl.js`, `xl.js`, `svdbmake.js`, `logo.js`, `lib/` | Copies made by `app/assemble.py`. Don't edit these here: edit them in `tools/`, then run `python app\assemble.py`. |

## Put it on GitHub Pages (website only, no command line)

Camera access on phones needs an `https://` address. GitHub Pages gives you one for free.

1. Sign in at https://github.com (or make a free account).
2. Click **+** (top right) > **New repository**. Name it, for example `tasky-scan`.
   - Choose **Public**. GitHub Pages on a free account needs a public repository. Nothing about your jobs is uploaded:
     only the app files go here.
   - Click **Create repository**.
3. On the new repository page, click **uploading an existing file**. Or use **Add file > Upload files**.
4. Open this `mobile\tasky-scan` folder in File Explorer. Select everything inside it: `index.html`,
   `manifest.webmanifest`, `sw.js`, `eclypse-link.html`, `LICENSE.txt` and every `.js` file, the `lib` folder and the `icons` folder.
   Drag them all onto the GitHub page. Keep the `lib` and `icons` folders as folders. Don't upload this README if you
   don't want to.
5. Wait for the upload to finish, then click **Commit changes**.
6. Go to **Settings** > **Pages** (left menu).
   - Under **Build and deployment** > **Source**, choose **Deploy from a branch**.
   - Pick **main** and **/ (root)**, then click **Save**.
7. After a minute or two the page shows **Your site is live at** `https://<your-name>.github.io/tasky-scan/`.
   That is the address to send to the installers.

**To update it later:** run `python app\assemble.py` on the computer. Then upload the changed files the same way:
**Add file > Upload files**, drag them in, and **Commit changes**. Same-named files are replaced. When a phone next
opens the app with signal, it picks up the new version by itself and shows "Tasky Scan was updated".

## Add it to the home screen

Do this once on each phone, with signal, so the app is saved for offline use.

**iPhone / iPad (Safari):**

1. Open the `https://…github.io/tasky-scan/` address in **Safari**. Chrome on iPhone can't add web apps on older iOS
   versions.
2. Tap the **Share** button: the square with an arrow, at the bottom of the screen (top right on iPad).
3. Scroll down and tap **Add to Home Screen**, then **Add**.
4. Open Tasky Scan from the new icon. The first time you press **Scan**, allow the camera.

**Android (Chrome):**

1. Open the address in **Chrome**.
2. Tap the **three-dot menu** (top right), then **Install app** or **Add to Home screen**, then **Install**.
3. Open Tasky Scan from the new icon. The first time you press **Scan**, allow the camera.

If the camera was refused by mistake:

- iPhone: **Settings > Safari > Camera**. Or, in Safari, the **aA** button > **Website Settings** > **Camera** > **Allow**.
- Android: Chrome menu > **Settings > Site settings > Camera**.

## How to use it

1. **Your name / company:** asked once. It is stamped on every scan, with the date and time.
2. **Open a file:** one of these:
   - the nLight wiring diagram PDF;
   - a Tasky scan PDF from the office (Barcode scanner > **Send to Tasky Scan**) or from another installer;
   - a scan `.json`.

   Big diagrams can take a minute. Only the riser one-lines are drawn, one at a time, with a progress line.
3. **Jobs:** tap a job to open it. The gear next to a job: **Export scan PDF**, **Share sticker data**,
   **Delete job**. (Import and merge is hidden since Dec 18 2026: people on the same job use a Tasky Hub job code.) Top right: the light bulb (dark mode) and EN / ES.
   When a new version of Tasky Scan is ready, a green **Update Tasky Scan** button shows here.
4. **Ports:** the % done and what is left (sensors, switches, relays / packs), then Eclypse > bridge > port. Tap a port.
5. **Drawing:** the port's one-line, full screen. Pinch to zoom, drag to move; the device to scan is yellow.
   Tap a device to pick it. ‹ › at the top go to the previous / next port; the back arrow goes to Ports.
   - **Scan** (green): the camera opens on the top half, the drawing stays below. Hold the barcode or QR code in the
     box: it beeps, stamps the ID (with your name, date and time) and moves to the next device. A double beep means
     the port is done. If that ID is already on another device, it asks before moving it.
   - **Light:** the flashlight (only on phones that allow it).
   - **More:** Type ID, Photo from storage, Skip (write why: only skips with a note count as done), Extra device
     (on the port but not on the drawing), Undo last.
   - Tap a device that is already scanned: Re-scan, Clear, take back a skip, or pick one ID of a conflict.
6. A red notice means a **conflict**: two different IDs on one device, usually from merging two people's files.
   Both IDs are kept and shown. It never stops you working.
7. The phone keeps the wiring diagram with the job, so drawings finish on their own even after the phone closes the
   app. A job made by the first version of Tasky Scan may miss some drawings: open the same wiring diagram once from
   Jobs and choose **Continue that job** (your scans are kept).

Merging is safe to repeat. Merging the same file twice changes nothing. Merging A into B gives the same result as B
into A.

## Limits

- It reads barcodes and QR codes only. It can't read the printed ID text: type it in when a code won't scan.
- The PDF is always written in English, so the office reads the same thing whatever language the phone uses.
- An app that re-saves the scan PDF (some PDF editors do) can drop the hidden scan data. Share the file as it is.
  The `.json` is a backup.
- iPhone / iPad need iOS 16.4 or newer.

## License

Copyright (c) 2026 Jeffrey Tasky. All rights reserved. Free for anyone to use, including on paid jobs; not to be sold,
charged for, copied to another site or rebranded. See [LICENSE.txt](LICENSE.txt) (also under **license** at the bottom of the
Jobs screen).

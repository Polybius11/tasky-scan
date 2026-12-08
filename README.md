# Tasky Scan (phone / iPad)

Tasky Scan is the phone and iPad companion to the **Barcode scanner** tool in Tasky lite. It uses the same scan files: a
job started on the computer can be scanned on phones and merged back, in any order.

- No logins and no accounts. It makes no network calls and loads nothing from the internet (no CDN).
- After the first visit, every file is kept on the phone, so it works with no signal.
- Scans are saved on the phone as you go, so closing the app loses nothing.
- Device names, models, tags and rooms are shown exactly as they are on the drawing. The buttons and messages can be
  English or Spanish (EN / ES on the start screen).

## What is in this folder

| File | What it is |
|---|---|
| `index.html` | The whole app |
| `manifest.webmanifest`, `icons/` | Its name and icons for "Add to Home Screen" |
| `sw.js` | Keeps the files on the phone for offline use. Its `VERSION` changes by itself when the files change. |
| `scanjob.js`, `riser.js`, `lib/` | Copies made by `app/assemble.py`. Don't edit these here: edit `tools/scanjob.js` and `tools/riser.js`, then run `python app\assemble.py`. |

## Put it on GitHub Pages (website only, no command line)

Camera access on phones needs an `https://` address. GitHub Pages gives you one for free.

1. Sign in at https://github.com (or make a free account).
2. Click **+** (top right) > **New repository**. Name it, for example `tasky-scan`.
   - Choose **Public**. GitHub Pages on a free account needs a public repository. Nothing about your jobs is uploaded:
     only the app files go here.
   - Click **Create repository**.
3. On the new repository page, click **uploading an existing file**. Or use **Add file > Upload files**.
4. Open this `mobile\tasky-scan` folder in File Explorer. Select everything inside it: `index.html`,
   `manifest.webmanifest`, `sw.js`, `scanjob.js`, `riser.js`, the `lib` folder and the `icons` folder.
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
3. **Ports:** the tree is Eclypse > bridge > port, with what is done on each.
   **Drawing:** the port's one-line. Pinch to zoom, drag to move. The device to scan next blinks yellow.
   Tap a device to pick it.
4. **Scan:** opens the camera. Hold the sticker's barcode or QR code in the box.
   - It beeps (and buzzes on Android), stamps the ID on the device, and moves to the next device.
   - A double beep means the port is finished.
   - If that ID is already on another device, it asks before moving it.
5. **Photo:** uses the phone's camera app instead, for when the live camera won't focus.
6. **Type ID:** type the ID by hand for a sticker that won't scan.
7. **Skip:** skips a device. Write why (no access, above a hard ceiling…). Only skips with a note count as done.
8. **Extra:** a device that is on the port but not on the drawing.
9. **Undo**, **More** (clear a scan, keep one ID of a conflict, take back a skip), **Previous / Next**.
10. The top bar always shows the % done and what is left: sensors, switches, relays / packs, other.
    A red bar means a **conflict**: two different IDs on one device, usually from merging two people's files.
    Both IDs are kept and shown. Tap the bar to find them. It never stops you working.
11. **Menu:**
    - **Share the scan PDF:** the drawings with every ID stamped on, plus a table. Send it by text, email or AirDrop,
      or save it to Files.
    - **Share the sticker data (.json):** for the Checklist, SensorView Plus and the Diagnostic Reader.
    - **Merge a file from someone else:** adds another person's scans to yours.
    - **Open the wiring diagram again:** brings back drawings missing on this phone.

Merging is safe to repeat. Merging the same file twice changes nothing. Merging A into B gives the same result as B
into A.

## Limits

- It reads barcodes and QR codes only. It can't read the printed ID text: type it in when a code won't scan.
- The PDF is always written in English, so the office reads the same thing whatever language the phone uses.
- An app that re-saves the scan PDF (some PDF editors do) can drop the hidden scan data. Share the file as it is.
  The `.json` is a backup.
- iPhone / iPad need iOS 16.4 or newer.

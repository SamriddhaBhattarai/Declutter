# Declutter: a free, private file cleanup app for Windows

Find duplicate files, old screenshots, forgotten installers and large videos, and free up disk space without losing anything important. Declutter shows files one at a time, like photos on a table, and you decide. Nothing moves until you have seen it and said yes.

## Install it

Declutter has a normal Windows installer, `Declutter-Setup-<version>.exe`. It needs no administrator rights and no other software.

**[Download the latest version](https://github.com/SamriddhaBhattarai/Declutter/releases/latest)**: under Assets, choose the file that ends in `.exe`.

GitHub builds it on a clean Windows machine after every change, runs all the safety tests, then installs it, uses it and uninstalls it.

The installer is not signed yet, so Windows may show a blue "Windows protected your PC" message. Uninstalling removes the app but never your files or your Holding Area.

## Run it from the code

You need [Node.js](https://nodejs.org) 20 or newer.

- **Easy way:** double-click `Start Declutter.cmd`. The first start downloads Electron, so it takes a few minutes.
- **In a terminal:** `npm ci`, then `npm start`.

Choose **Practise first** to try everything with pretend files.

| Command | What it does |
|---|---|
| `npm start` | Opens the app |
| `npm test` | Runs every safety test on fake files |

## What it suggests

| Type | Rule |
|---|---|
| Duplicates | Identical content. One copy always stays: clean name first, then outside Downloads, then the older one |
| Installers | In Downloads, with an installer name or type, at least 30 days old |
| Screenshots | By name or a Screenshots folder, at least 30 days old |
| Large files and videos | Videos over 50 MB and other recognisable files over 200 MB, not changed for 30 days |
| Photos | Shown for you to decide, newest day first. Images under 50 KB are left out |
| Temporary files (optional) | Only types that programs make for themselves, such as `.tmp` and `.log`, unused for 7 days |
| App leftovers (optional) | App-data folders with no matching installed app, unused for 90 days, with nothing personal inside |

The app puts every suggestion in one of two groups:

- **Safe to clear:** duplicates and temporary files. You lose nothing by deleting them.
- **Your decision:** installers, large files, app leftovers, screenshots and photos. Only you know if you still need them.

**Not sure what a file is?** Press **Open and check** to see it in its normal app. A small window stays on top so you can keep or delete it when you have looked.

You can also find look-alike photos, see your installed apps by size, and protect folders that Declutter should never touch.

A file is never suggested just for being old. System folders, cloud-synced folders, network drives, code projects, game asset packs, program folders, password files and names that suggest important documents are left alone.

## Organise: put files in their place

- **Quick tidy** looks at loose files on your Desktop and in Downloads and suggests a place for each kind, with a reason: PDFs in Documents, photos in Pictures by year, and so on. You can change any place or untick any file.
- **Look around** shows what is in your everyday folders and how much space it uses. Tick files or folders, pick them up, open another folder and put them down.

You approve every move. Nothing is overwritten, and any tidy can be put back, even after a restart. Folders you already arranged, shortcuts, programs, code projects and cloud folders are left alone. Files only move within one drive.

## Safety rules

1. Nothing moves until you have seen its details, ticked it, and confirmed in a Windows dialog that the page cannot fake.
2. Files go to a Holding Area on the same drive and can be put back. Restoring never overwrites anything.
3. Every file is checked again after you confirm. If it changed, it stays.
4. A duplicate is compared byte by byte before it moves, and so is the copy that stays.
5. Declutter never deletes a file itself. When you ask, it sends held files to the Windows Recycle Bin.
6. Each move is recorded before it happens, so a crash or power cut loses nothing.
7. When unsure, it does nothing.

8. Files are opened only when you ask, and only types that show content. Programs, scripts and web pages are never opened, because opening them would run them.

## Your data stays yours

- **Nothing leaves your PC.** There is no account, server, database or tracking. The app stays offline unless you ask it to tell you about new versions. Then it asks GitHub for the newest version number once a day, and sends nothing about you.
- **Other people cannot see your files.** Each Windows account has its own settings and Holding Area. On a second drive, Declutter locks the Holding Area to your account. PC administrators can always get access, as with any Windows folder.
- **There are no keys or passwords** in the code, and a test checks for them.

Read the full [privacy policy](docs/PRIVACY.md) and [how Declutter protects you](docs/SECURITY.md).

Electron is its only package, pinned to one version.

## How it is built

```
 Window (ui/)            draws the screens, has no access to files
    |  asks by file id
 Main process            checks every request, shows the real confirmation dialog
    |            |
 Scan process   Move process
 (read-only)    (safety engine)
```

| Folder | Job |
|---|---|
| `src/engine/` | Safety engine: rules, moving, restoring, undo |
| `src/scanner/` | Finds suggestions. Read-only |
| `src/app/` | Electron: window, processes, dialogs, settings |
| `ui/` | The page: layout, style and behaviour |
| `practice/` | Pictures for the practice files |
| `installer/` | Builds the Windows installer and tries it. Not part of the app |
| `test/` | Safety tests, including tripwires against dangerous code |

## Known limits

- An important document with an ordinary name, such as `IMG_2031.jpg`, cannot be recognised by its name. Your review is the protection.
- Held files still use disk space until you recycle them and empty the Recycle Bin.
- OneDrive and other cloud folders are skipped, even if your Pictures folder is inside one.
- HEIC and TIFF photos cannot be previewed. The app says so and asks you to open them first.
- Photos are grouped by the date the file last changed, not the date the picture was taken.
- The small Keep or Delete window stays in the corner of the screen. It does not follow the opened window.
- Look-alike photos are only similar, so nothing is picked for you.
- App leftovers are a careful guess. The list of installed apps comes from Windows, and some portable apps are not in it.
- The installer is not signed yet, so Windows warns about it.

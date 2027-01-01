# Security

## Report a problem

Please report security problems privately: on the GitHub page, open **Security**, then **Report a vulnerability**. If that button is missing, open an issue that says only that you found a security problem, without details.

Only the latest version gets fixes.

## What protects you

| If someone tries to... | This stops it |
|---|---|
| Make Declutter delete or move files by itself | Every move needs a click in a real Windows dialog, which the page cannot fake. There is no permanent-delete code, and a test fails if anyone adds it |
| Attack through a file name | Names are only ever shown as text. Hidden characters are made visible |
| Attack through a harmful photo | Photos are opened in a sandboxed window with no access to files or the internet |
| Attack through a harmful program or data file | Declutter never runs them. It reads small parts with strict limits |
| Send your data out | Web requests, name lookups and the browser engine's video-call channel are all blocked and tested in the window. If you switch on update notes, one small separate part asks GitHub for a version number and nothing else |
| Push a fake update | Declutter only accepts a version number from one fixed GitHub address, and never installs anything by itself |
| Trick it with links or a swapped file | Real locations are checked, files are checked again after you approve, and nothing is overwritten |
| Plant bad settings or records | They are checked like any other input, and bad parts are ignored |
| Turn the installed app into a tool for running other code | Electron's run-as-Node, debugging and outside-code options are switched off, and the app checks its own code package |
| Slip something into the build | Every build step is pinned to an exact version, and each installer gets a signed record of where it was built |

## What no app like this can stop

- **Malware that is already running as you** can read your files directly and can change any program you installed. Keep Windows Security switched on.
- **An administrator of the PC** can open any folder.
- **A fake Declutter from another website.** Only download it from the official GitHub Releases page.

The installer is not signed with a Windows certificate yet. You can check a download with [GitHub's tool](https://cli.github.com): `gh attestation verify Declutter-Setup-<version>.exe --repo SamriddhaBhattarai/Declutter`

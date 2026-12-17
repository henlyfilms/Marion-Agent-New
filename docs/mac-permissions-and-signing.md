# macOS permissions and local signing

Marion Agent needs macOS permissions to read your files, control other apps, and see your screen.
macOS (TCC) keeps each permission for one code signature. If the signature changes, macOS can remove
the permission. This page tells you how to check the permissions and how to keep them after each
build.

## Permissions health

Open **Settings → General → Permissions**. The **Permissions health** rows show the real state of
each permission. Each row has a state, a short reason, and a **Settings** button that opens the
correct pane of System Settings.

| Permission | Test | System Settings pane |
| --- | --- | --- |
| Full Disk Access | Open `~/Library/Application Support/com.apple.TCC/TCC.db` for read, then close it. Marion Agent reads no data from it. | `Privacy_AllFiles` |
| Files and Folders | List the first item of Desktop, Documents and Downloads. | `Privacy_FilesAndFolders` |
| Removable Volumes | List the first item of each volume in `/Volumes` that is not the startup volume. Each volume shows its own result. | `Privacy_FilesAndFolders` |
| Accessibility | Ask Electron if the app is a trusted Accessibility client, with no prompt. | `Privacy_Accessibility` |
| Screen Recording | Read the Screen Recording state from Electron. | `Privacy_ScreenCapture` |
| Automation | Call `AEDeterminePermissionToAutomateTarget` with "ask" set to false, for each app that is open. | `Privacy_Automation` |

The Automation rows are Finder, System Events, Terminal, DaVinci Resolve
(`com.blackmagic-design.DaVinciResolve`), Calendar, Contacts, Mail, Notes, Reminders, Messages and
Safari. When DaVinci Resolve is open and access is on, Marion Agent sends a real Apple event that
reads its name and version. The row shows the version.

### States

| State | Meaning |
| --- | --- |
| Allowed | A real test passed. |
| Off | macOS blocked the test (`EPERM` or `EACCES`), or macOS reports that the permission is off. |
| Not asked | macOS did not ask you yet. Select **Ask macOS**. |
| Not installed | The app is not on this Mac. |
| Not open | The app is not open. Select **Ask macOS**, or open the app and select **Check again**. For DaVinci Resolve, open the app. |
| Check failed | The test failed for a different reason, or did not finish in time. |

### Rules of the check

- A check never shows a macOS dialog. A check never opens or quits an app.
- Only the **Ask macOS** button can show a macOS dialog.
- macOS can ask for Automation only when the app is open. When the app is closed, **Ask macOS** opens
  it hidden and in the background, asks, shows the answer, and closes the app if it is still hidden.
  After that the row shows **Not open** at the next check. Marion Agent never opens DaVinci Resolve.
- Each file test has a deadline of 3 seconds. The Automation test has a deadline of 15 seconds.
- The tests run in the Marion Agent process, or in an `osascript` child process. macOS gives the
  result of the child process to Marion Agent, because Marion Agent is the responsible process.
- The rows check again when the Marion Agent window gets focus, for example when you come back from
  System Settings.

### Limits

- macOS shows a dialog the first time an app lists Desktop, Documents, Downloads or a removable
  volume. To prevent this dialog, Marion Agent lists a folder only when Full Disk Access is on, or
  when macOS reports that the folder access is on. For the other folders, Marion Agent reads the
  state from `TCCAccessPreflight` (a private TCC function). This function does not show a dialog.
- A volume that macOS does not protect, such as a second internal volume, can show **Not asked**
  when Full Disk Access is off.
- macOS gives a new Screen Recording permission to Marion Agent only after a restart of Marion Agent.
  Until then macOS reports **Off**, and the row tells you to quit Marion Agent and open it again.
- Accessibility has no "not asked" state in macOS. When it is not on, the row shows **Off**.

## Local signing

The **Local signing** row shows the state of the `Marion Agent Local Signer` certificate, and the
signature of the app copy that runs now.

| Signer state | Meaning |
| --- | --- |
| Ready | The certificate is in your login keychain and macOS trusts it for code signing. |
| Not trusted | The certificate is in your keychain, but macOS does not trust it yet. Select **Trust it**. |
| Missing | The certificate is not in your keychain. Select **Set up**. |

**Set up** runs `scripts/setup-local-signing.sh setup`. The packaged app runs the copy in
`Contents/Resources/signing/`. The script:

1. Makes a code signing certificate and key, and imports them into your login keychain.
2. Asks macOS to trust the certificate for code signing. macOS shows its own dialog (Touch ID or
   password).
3. Signs a test file. macOS can ask to let `codesign` use the key. Type your login password and
   select **Always Allow**.

Marion Agent keeps no secret. The renderer cannot send a path or an argument to the script. The
setup has a deadline of 5 minutes. An error tells you what to do.

You can also run the script in Terminal:

```bash
scripts/setup-local-signing.sh          # set up
scripts/setup-local-signing.sh status   # show the state
```

## Signing a build

`build/mac-update-signature.mjs` signs each build in this order:

1. `Marion Agent Local Signer`, if it is in the keychain.
2. A Developer ID Application identity, if one is in the keychain.
3. An ad-hoc signature. The build log shows a loud warning, because macOS can then remove the
   permissions after the install.

`bun run ship:local` (`scripts/install-local-build.ts`) checks the new bundle before it replaces
`/Applications/Marion Agent.app`:

- `codesign --verify --deep --strict` must pass, and the bundle must have a designated requirement.
  If not, the install stops and the installed app does not change.
- The log shows the signing authority and the designated requirement.
- If the authority is not `Marion Agent Local Signer` or a Developer ID, the log shows a loud
  warning.

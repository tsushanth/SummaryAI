# MeetingMind release checks (`com.kreativekoala.meetingmind`)

Run before every Play release, on one phone: S22 (R5CT61VZ33V, 3-button nav) preferred, else Pixel 9 (41111FDAP0005H, gesture nav). About 10-15 minutes.
Test the `.prtest` build (`com.kreativekoala.meetingmind.prtest`: release config from the same commit as the AAB, built with `-I ~/Documents/reports/release-checks/prtest.init.gradle`). Never touch the owner's Play install of `com.kreativekoala.meetingmind`. Google sign-in cannot complete on a sideloaded build: use an email or throwaway test account.
Record the result with `~/.claude/scripts/release-check-record.py` (see `~/Documents/reports/release-checks/README.md`). Use the check ids below (F1..F10, C1.., X1..) as the `name` prefix, e.g. `F2 offline on launch`.
Pass everywhere means: no crash or ANR, every tap visibly does something, no raw `HTTP 4xx` / exception text, nothing tappable under the status or nav bar.

```sh
P=com.kreativekoala.meetingmind.prtest; S=$(~/.claude/scripts/phone-serial.sh R5CT61VZ33V)   # or 41111FDAP0005H
adb -s $S shell cmd connectivity set-chain3-enabled true                 # block THIS app's network (never airplane mode / Wi-Fi off)
adb -s $S shell cmd connectivity set-package-networking-enabled false $P
adb -s $S shell cmd connectivity set-package-networking-enabled true $P   # unblock, then: set-chain3-enabled false
adb -s $S shell cmd uimode night yes                                     # dark mode; 'night no' to undo
adb -s $S shell cmd locale set-app-locales $P --locales de-DE            # German for this app only; omit --locales to reset
adb -s $S logcat -b crash -d | grep $P                                   # must be empty at the end
```

## 1. Fixed matrix (always run)

| id | Check | How | Pass |
|---|---|---|---|
| F1 | Cold start, fresh install | `adb uninstall $P` (the .prtest copy only), install the .prtest APK from the release commit, launch | first screen within 5 s, onboarding reaches the main screen, no crash |
| F2 | Offline on launch | block network, force-stop, launch | Force-stop, open on Recordings: "Couldn't load your recordings" + Retry, not "No recordings yet"; no spinner over 10 s |
| F3 | Offline mid-action | Recording detail > Play while blocked: "Couldn't play the audio..."; unblock, Play plays | the message shows within 15 s; the control works again after unblocking; no duplicate or lost data |
| F4 | Permission refused for good | RECORD_AUDIO: Record > Grant permission. Deny twice ("Don't allow" both times), or `pm revoke` + `pm set-permission-flags $P <perm> user-fixed` | the tap says access is off and offers a way to Settings (app info); after allowing, the feature works |
| F5 | No app to open a link | disable browsers: `pm disable-user --user 0 com.android.chrome` (+ `com.sec.android.app.sbrowser` on S22); tap Settings > Manage subscription (Play); re-enable with `pm enable` | a message such as "No app on this phone can open this", no crash |
| F6 | Expired / invalid session | sign in with a throwaway test account, then invalidate it server-side (delete the account or its sessions), relaunch, use Recordings list, Search, Action items | sign-in screen or a "sign in again" message; no raw 401/403, no blank screen, no silent tap |
| F7 | Nav bar (3-button on S22, gesture on Pixel 9) | on every screen visited in this run, look at the bottom and top edges; screenshot the main screen and one sheet/dialog | no button, field or last list row under or behind the nav or status bar; lists scroll clear of it |
| F8 | Dark mode | `cmd uimode night yes`, relaunch, repeat C1 | all text and icons readable, dialogs and paywall included |
| F9 | German (long text) | `cmd locale set-app-locales $P --locales de-DE`, relaunch, open the C-flow screens | no clipped or overlapping button/tab/dialog text; reset afterwards |
| F10 | Random-tap crash sweep (stands in for the pre-launch report) | `adb -s $S shell monkey -p $P --throttle 300 --pct-syskeys 0 -v 1500` on the .prtest package only (`--pct-syskeys 0` keeps it off system settings). Signed in only with the throwaway test account, never a real one. | the run completes; no `CRASH` / `ANR` in its output and `logcat -b crash` has nothing for $P |

## 2. Core flows

| id | Flow | Steps | Pass |
|---|---|---|---|
| C1 | Record | Record > 20 s of speech > Stop | the recording uploads and appears in Recordings |
| C2 | Summary | Open that recording | transcript and summary appear within 3 min (or a processing state) |
| C3 | Search | Search > type a word from it | the recording is found |
| C4 | Action items | Action items tab | items listed or an empty-state message |

## 3. Changed in this release

Filled in by the release agent from the PRs since the last Play release (`git log <last-release-tag-or-sha>..HEAD --merges`). One row per user-visible change; ids X1, X2, ...

| id | PR | Change | Steps | Pass |
|---|---|---|---|---|
| X1 | #381 | Share export sheet shows a plain share error, never raw system text; closing it shows nothing | Recording detail > Share/export > pick a format, then close the chooser | share sheet opens; closing it shows no "Job was cancelled" or exception text |
| X2 | #381 | Settings links with no app to open them show a message | Settings > Privacy / Terms / Contact (browser available: each opens; see F5 for the no-app case) | each tap visibly opens something or shows a message |
| X3 | #381 | Leaving Recordings mid-load and signing out no longer log false failures | open Recordings and switch tab at once; sign out | no error toast; no crash |

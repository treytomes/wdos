# TODO — test the Windows installers in Windows Sandbox

The installers have been tested on the machine that built them
([TODO-TAURI.md](TODO-TAURI.md), section 1). This is the test on a Windows
that never had Node, Rust or Visual Studio: Windows Sandbox, a throwaway copy
of Windows 11 that is discarded when it closes. Its user is an administrator,
so the MSI, which installs for every user, can be tested here too.

`tools/tauri-check.mjs` cannot reach into the sandbox, so the checks are typed
by hand. When this is done, record the result in TODO-TAURI.md, in section 1's
installer item, and delete this file.

## 1. Set up

- [x] Windows Sandbox enabled (2026-12-12): Windows 11 Enterprise, with
      virtualization on. Enabled from an elevated PowerShell with
      `Enable-WindowsOptionalFeature -Online -FeatureName
      Containers-DisposableClientVM -All`, or from "Turn Windows features on
      or off".
- [ ] Restart the laptop. **Windows Sandbox** then appears in the Start menu.
      If it fails to start with a policy or access error, Group Policy is
      blocking it, and that is a request for IT.
- [ ] Build the installers if `src-tauri/target/release/bundle/` is missing or
      older than the code: `npm run tauri:build`.
- [ ] Save this as `wdos-installer.wsb`, outside the repository. Double-click
      it, and the sandbox starts with the bundle folder open, read-only, so
      nothing inside can change the files on the disk. Networking is on.

```xml
<Configuration>
  <MappedFolders>
    <MappedFolder>
      <HostFolder>C:\Users\TreyTomes\projects\wdos\src-tauri\target\release\bundle</HostFolder>
      <SandboxFolder>C:\Users\WDAGUtilityAccount\Desktop\bundle</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>
  </MappedFolders>
  <LogonCommand>
    <Command>explorer.exe C:\Users\WDAGUtilityAccount\Desktop\bundle</Command>
  </LogonCommand>
</Configuration>
```

## 2. The checks

Type these at the wdos prompt, once for each installer. What each should do
is in its comment.

```lisp
(cat "/etc/store.txt")           ; a "home: ..." line, not "memory only"
(ls "/mnt/host")                 ; lists the folder wdos was started from
(call-with-output-file "/mnt/host/t.txt" (lambda (o) (write-string "hi" o)))
(cat "/mnt/host/t.txt")          ; hi
(cat "/dev/net/example.com")     ; the page, with "Example Domain"
(define kept 4242)
(save "/home/t.img")
(define kept 0)
(restore "/home/t.img")
kept                             ; 4242
(let spin () (spin))             ; then Ctrl+C: "error: interrupted"; type abort
```

## 3. NSIS

- [ ] In a fresh sandbox, run `nsis\wdos_0.1.0_x64-setup.exe`. Note whether it
      downloads WebView2 during setup: that says whether the sandbox lacked it.
- [ ] Start wdos from the Start menu, and run the checks.
- [ ] Uninstall from Settings → Apps, and note anything it leaves behind.

## 4. MSI

- [ ] Close the sandbox and start a fresh one, so the MSI is tested alone.
- [ ] Run `msi\wdos_0.1.0_x64_en-US.msi`.
- [ ] Start wdos from the Start menu, and run the checks.
- [ ] Note where `/mnt/host` points. The MSI installs under Program Files,
      which only an administrator can write: the sandbox user is one, so a
      write there works here and would be refused for a normal user. That
      bears on TODO-TAURI.md's "`/home` on the app's data directory".

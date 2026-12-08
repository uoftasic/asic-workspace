# Changelog

## Unreleased

- The default image is `hpretl/iic-osic-tools:2026.11`, the tag that `uoftasic/workspace` moves to in `pdk/volare.lock`. The extension uses this default only in folders without a `volare.lock`; a clone that still pins `2026.08` keeps using `2026.08`, and the `uoftasic.imageTag` setting still overrides both.
- The 2026.11 image adds two PDKs, ASAP7 (`asap7`) and ICsprout 55nm (`ics55`). The PDK picker names them and the `uoftasic.defaultPdk` setting accepts them. In a folder without the workspace's `common/.designinit`, the extension sets `STD_CELL_LIBRARY` to `asap7sc7p5t` and `ICsprout55_SC9T_BASIC_SVT`, the libraries the image's `sak-pdk-script.sh` picks.
- What each PDK works with is in the PDK picker, under each PDK's name, and in the tooltip of each PDK in the sidebar. For asap7 it reads "XSchem, ngspice, KLayout (PCells, DRC, LVS), LibreLane. No Magic or netgen", and for ics55 "Digital only: LibreLane, KLayout (DRC, LVS). No SPICE models, XSchem, Magic or netgen". The message after a switch to one of them says what it lacks. The picker no longer shows the KLayout technology name, which the sidebar's KLayout row still has.
- Neither asap7 nor ics55 has a Magic technology, so **Launch Magic** on one of them shows a message saying so instead of opening Magic, which would have started with its `minimum` technology. ics55 has no SPICE models or XSchem symbols, so **Launch XSchem** on ics55 does the same. The sidebar's Magic and XSchem rows say when the active PDK has no setup for them.
- For a PDK that klayout-magic-pcells doesn't support, such as asap7 and ics55, the extension's own PDK switch no longer adds the workspace's `klayout/` folder to `KLAYOUT_PATH`, as the workspace's `.designinit` now does. Before, KLayout on asap7 showed the Magic menu and the four other PDKs' `*_magic` libraries, none of which work on an asap7 layout.
- The smoke test's results list `INFO` lines from `smoke_test.sh` with an info icon. The workspace's `smoke_test.sh <pdk>` prints one for each tool a PDK has no setup for.
- Checked in the 2026.11 image: sky130A and gf180mcuD are still symlinks into `/foss/pdks/ciel`, the four course PDKs keep their standard cell libraries, KLayout technology names and Magic technology files, and `xsel`, which the clipboard tests use, is still there.

## 0.2.4

- Settings for a course repository that isn't `uoftasic/workspace`, such as ECE334's. The repository's `.devcontainer/devcontainer.json` can set them under `customizations.vscode.settings`:
  - `uoftasic.courseName`: the name the **Workbench** view shows for the folder, in place of "UofT ASIC Workspace".
  - `uoftasic.courseManualUrl`: the page that **Course Manuals** and **UofT ASIC: Open Course Manuals** open. Without it, they open https://edu.uoftasic.com/ as before.
  - `uoftasic.allowedPdks`: the PDKs the course uses. With one, such as `["sky130A"]`, there is no PDK switch in the sidebar, the **EDA Tools & PDK** view's title bar or the Command Palette, and ASIC Shell terminals and XSchem, KLayout and Magic started from VS Code use that PDK, even when an earlier switch saved another one in `uoftasic.defaultPdk`. Before, in a course whose `common/.designinit` always loads sky130A, a switch to IHP gave a new ASIC Shell `PDK=sky130A` with IHP's `PDKPATH` and `STD_CELL_LIBRARY`. With several PDKs, **Switch Active PDK** offers only those of them that are in the image.
- The **Course Modules** view shows only in a folder with `scripts/add_module.sh`, as a `uoftasic/workspace` clone has, because **Add Course Module** runs that script. In other folders, the **Course Manuals** link moves to the **Workbench** view and **Add Course Module** isn't in the Command Palette. The view's "Clone UofT ASIC Workspace..." row, shown in folders that aren't a clone, goes with it; with no folder open, the **Workbench** view still has that row.
- The **Open Course Manuals** command no longer has "(edu.uoftasic.com)" in its name.
- In a `uoftasic/workspace` clone, which sets none of these settings, the sidebar, the status bar and the PDK switch are as they were.

## 0.2.3

- After **Dev Containers: Rebuild Container** with a Jupyter notebook open, the notebook ran cells only up to the first plot or slider. The next cell stayed queued, with the kernel idle, until you reloaded the window. Now, when the extension starts for the first time in a new container, it waits for the Jupyter extension, then closes the notebook tabs VS Code restored and opens them again in the same editor groups, with the same tab active. It saves a notebook with unsaved changes first, and leaves one that can't be saved as it is. In the rare layout where closing a group's tabs would move other editor groups, it reloads the window instead. The **UofT ASIC Workbench** output channel says what it did.

## 0.2.2

- New icon, with the UofT ASIC maple leaf in the middle of the chip.

## 0.2.1

- First release on the VS Code Marketplace, as `uoftasic.uoft-asic-workbench`. The extension is the same as 0.2.0.

## 0.2.0

- In a folder with a Dev Container configuration (`.devcontainer/devcontainer.json`), as a `uoftasic/workspace` clone has, the workbench runs in that Dev Container. On your computer, the sidebar's start action, the status bar item and **Start Workbench Container** reopen the folder in the container with VS Code's Dev Containers extension. If Dev Containers isn't installed, they offer to install it, then reopen. A command that needs the container, such as a tool launch, an ASIC Shell or the smoke test, asks before it reopens the folder. The extension doesn't add a prompt of its own when the folder opens; Dev Containers already shows one.
- **Start Workbench Container without Dev Containers** (in the Command Palette and the Workbench view's `...` menu) starts the container with Docker or Podman, as 0.1 did. The new `uoftasic.useDevContainer` setting, on by default, turns the Dev Container start off. In editors that can't install Dev Containers, such as VSCodium, in folders without a Dev Container configuration, and when a container from `scripts/start_vnc.sh` is already running, the extension starts or uses its own container as before.
- The EDA Desktop tab connects in a Dev Container. The tab runs on your computer, and it dialed the desktop's port there, where nothing listened, so it stayed on "Reconnecting". It now dials the address VS Code forwards to that port. In a Dev Container the tab's proxy listens on port 6081 when it is free, so VS Code forwards the same port each time the window opens. Other remote windows (SSH, WSL) take the same path; they weren't tested.
- In a Dev Container, an EDA Desktop tab opened while the desktop is still starting shows "Waiting for the EDA desktop in this container to start..." and connects when it is up. The extension also sets TigerVNC's `SendPrimary=0` there, as it does in containers it starts.
- ASIC Shell terminals print the `ASIC-EDU:` banner once, with the terminal's PDK. They printed it two or three times.
- In a container, the PDK picker lists sky130A and gf180mcuD again. In the 2026.08 image they are symlinks, and the extension listed only real folders, so the Dev Container's picker offered only the two IHP PDKs.
- The extension pack adds Jupyter (`ms-toolsai.jupyter`) for the course notebooks.
- The README says how to use the extension in the workspace's Dev Container, and that Docker or Podman is the supported setup. Apple's `container` runtime doesn't work with Dev Containers; the extension can still start a container with it.

## 0.1.1

- ASIC Shell terminals stay on the PDK you picked. Before, the terminal's interactive shell loaded the workspace's `.designinit` again and went back to sky130A. The extension now passes the PDK in `ASIC_EDU_PDK`, and in a `uoftasic/workspace` clone the workspace's `common/.designinit` loads it for terminals, tool launches and the smoke test. This needs a clone whose `common/.designinit` reads `ASIC_EDU_PDK`; run `git pull` in the workspace to get it. In other folders and in older clones, the extension uses its own switch.
- The PDK picker, its confirmation message, the status bar, the sidebar and the PDK label above the desktop say that the PDK switch covers ASIC Shell terminals and the tools started from VS Code, and not the EDA desktop's own terminal and icons.
- XSchem started from VS Code in a `uoftasic/workspace` clone found none of the PDK's symbols, because the workspace's `common/xschemrc` added the PDK's symbol folder to XSchem's library path without a `:` separator. After `git pull` in the workspace, that file loads the PDK's own XSchem setup and XSchem finds them.
- The Smoke Test command runs the workspace's smoke test on sky130A even when another PDK is active, so it no longer warns that your shell is on another PDK.
- **Add Course Module** runs `scripts/add_module.sh` in the container, as `mod add` does, instead of running git on your laptop. It starts the container first when needed.
- With clipboard sync on, `Ctrl+V` and `Ctrl+Shift+V` in the EDA desktop (and `Cmd+V` and `Cmd+Shift+V` with the macOS `Cmd→Ctrl` toggle) wait up to 0.3 s for your laptop clipboard to reach the desktop, so the first paste after a copy on your laptop no longer pastes the desktop's old clipboard.
- The extension starts only in a folder with `pdk/volare.lock` or `common/.designinit`, or when you use it (its sidebar, a command, its terminal profile, a SPICE file). Other VS Code windows no longer look for Docker, Podman or Apple `container` at startup.

## 0.1.0

- Initial release of **UofT ASIC Workbench** by the UofT ASIC Team.
- Embedded noVNC EDA desktop Webview with automatic bidirectional clipboard sync (`SendPrimary=0`), live viewport resizing, and macOS `Cmd→Ctrl` ergonomics.
- First-class OCI runtime support for Apple `container`, Docker, and Podman, plus automatic in-container detection.
- Full support for all open PDKs in `hpretl/iic-osic-tools:2026.08` (`sky130A`, `ihp-sg13g2`, `ihp-sg13cmos5l`, `gf180mcuD`).
- Integrated container shell profile with clickable `/foss/designs/...` terminal links.
- Context actions for XSchem, KLayout, Magic, ngspice, Python/shell scripts, and host-side Surfer waveform viewing.
- First-class `uoftasic/workspace` support (`volare.lock`, `mod` course modules, structured smoke test runner, CRLF fixer) alongside generic ASIC design folders.

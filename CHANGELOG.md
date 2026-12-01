# Changelog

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

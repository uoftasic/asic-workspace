# Changelog

## 0.1.0

- Initial release of **UofT ASIC Workbench** by the UofT ASIC Team.
- Embedded noVNC EDA desktop Webview with automatic bidirectional clipboard sync (`SendPrimary=0`), live viewport resizing, and macOS `Cmd→Ctrl` ergonomics.
- First-class OCI runtime support for Apple `container`, Docker, and Podman, plus automatic in-container detection.
- Full support for all open PDKs in `hpretl/iic-osic-tools:2026.08` (`sky130A`, `ihp-sg13g2`, `ihp-sg13cmos5l`, `gf180mcuD`).
- Integrated container shell profile with clickable `/foss/designs/...` terminal links.
- Context actions for XSchem, KLayout, Magic, ngspice, Python/shell scripts, and host-side Surfer waveform viewing.
- First-class `uoftasic/workspace` support (`volare.lock`, `mod` course modules, structured smoke test runner, CRLF fixer) alongside generic ASIC design folders.

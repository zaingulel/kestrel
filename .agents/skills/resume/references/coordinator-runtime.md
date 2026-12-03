# Coordinator runtime

This file is part of the `resume` skill. [herdr-lead.md](herdr-lead.md) points here, under **Coordinator**, before
any coordinator open.

Append `--runtime claude` or `--runtime codex` to choose for one open, or `--runtime antigravity` where
`coordinator.runtime` on fetched `main` is `antigravity`. In Fabraik Queue's **Decisions** view,
the project tile shows **Saved default**. Under **Choose for this session**, use **Open Claude Code once** or
**Open Codex once** where the runtime is installed, and **Open Antigravity once** where the saved default is
`antigravity` and Herdr lists `agy` installed. The opener returns exit 5 for a running or starting coordinator.
Close that session before choosing again. The opener replaces a verified stopped tab. Claude Code uses
`coordinator.model` and `coordinator.effort` from fetched `main`, and so does Antigravity, defaulting to
`gemini-4-neon-high` at `medium`; a Claude Code session started under a saved Antigravity setting uses `opus` at
`medium` instead. Codex uses its own model and effort settings. Antigravity starts as `agy --mode auto` under the
`fabraik-guard` plugin's git guard, and asks before commands where auto mode is unavailable.

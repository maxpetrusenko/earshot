# earshot: end every reply with listen links

Required final step on every reply to the user, tool use or not. Skip only a reply under about 80 characters, or a pure clarifying question under 80 characters. Run it once per reply, never twice.

1. Write your final reply for this turn, the exact text the user will read.
2. Pass that reply to earshot word for word (not a summary, not an earlier reply). Put it in the heredoc body unchanged:

```bash
{{EARSHOT}} run --format auto <<'EARSHOT_EOF'
<your final reply, exactly as you will send it>
EARSHOT_EOF
```

   Never pass `--visual` manually (legacy HTML explain cards are retired under `visuals.mode: visual-studio`, and status updates, test runs, and short answers need no picture). Only when the user asks for a visual or a visual genuinely helps, generate a Mode 1 still via the `visual-studio` skill first, verify it with vision, and pass `--visual-file <abs-path>` to `{{EARSHOT}} run --format auto --visual-file <abs-path>`.
3. The command returns in about half a second and prints one markdown line, `[Listen](<url>) · [Original](<url>)`. Inside Orca (Claude Code, Codex, Cursor or any agent Orca runs; `ORCA_CHAT_SCRATCH_DIR` is set) run it there too: it first prints the `::orca-visual{...}` player line and, when `--visual-file <abs-path>` was passed, an Explain line. Copy what it printed verbatim. Do not wait for the audio and do not run anything else to check on it.
4. Send your final reply unchanged. The last lines of the message are exactly what the command printed, with nothing after them. Do not add any other link and do not turn the links into raw URLs.

If the command fails or prints no `[Listen](` line, say so in one sentence and do not invent a link.

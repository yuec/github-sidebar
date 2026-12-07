# GitHub Wakeup Events

Messages starting with `[GitHub Wakeup]` and ending with `ref: repo=<owner/repo> number=<N> kind=<issue|pr> action=<action> event=<key>` are local wakeup events dispatched by the GitHub Wakeup plugin:

1. Always read the full Issue or PR canonical body and comment/review timeline before acting by calling `gh_wakeup_read_session(repo, number, refresh=true)` (or using `gh` in the target project directory). Never rely solely on the compact wakeup summary.
2. Follow the target repository's own `CLAUDE.md`, `AGENTS.md`, and SOP rules (for example, claim format, review sign-off format, and branch/PR policies).
3. The plugin never posts GitHub comments automatically on your behalf. Confirm intent or follow repository SOP explicitly before calling `gh_wakeup_reply` (use `dryRun=true` when previewing).

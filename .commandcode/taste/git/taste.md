# Git Workflow Preferences

- Commits include a `Co-authored-by: CommandCodeBot <noreply@commandcode.ai>` trailer. Confidence: 0.8
- Uses the `cortex` HTTPS remote (with token auth) for pushing, not the `origin` SSH remote. Confidence: 0.7
- Commit messages follow a conventional format: `<type>:` prefix for documentation commits (e.g., `docs: brainstorm ...`), brief summary, blank line, then detailed body. Confidence: 0.65
- Stages with `git add -A` and commits with a heredoc (`git commit -F - <<'EOF'`) rather than inline `-m` flags. Confidence: 0.65
- After writing a new spec doc, creates a dedicated commit for just that file (not bundled with unrelated changes). Confidence: 0.6

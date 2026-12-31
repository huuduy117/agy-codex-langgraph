# Reporting a security issue

Use a private channel. If the repository offers **Security → Report a vulnerability**, use it. Otherwise contact the repository owner or a maintainer through an existing private channel. If you lack one, request a private contact without describing the vulnerability. Keep exploit details and sensitive data out of issues, pull requests and CI logs.

Include the affected commit, platform, configuration names, impact, minimal reproduction using dummy data, and any safe workaround. Remove credentials, private paths, real prompts, source excerpts and identifying details. Never attach an entire SQLite database, raw agent transcript or environment file.

## Running Studio safely

- Keep the UI and API on loopback. Treat access to Studio as access to local files and model sessions. Avoid public tunnels.
- Use Dry-run for unfamiliar workflows. Inspect a target repository and its instructions before enabling real agents. A Git worktree shares resources with the host.
- Store secrets outside version control. Treat SQLite snapshots, checkpoints, model results and CLI profiles as private. Clearing visible logs does not erase those records.
- If a credential leaks, revoke or rotate it at the provider, restrict access to exposed artifacts and notify the maintainer privately. If a run may have modified unexpected files, stop it and inspect the diff before resuming.

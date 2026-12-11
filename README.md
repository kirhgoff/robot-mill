# robot-mill

A self-hosted agent farm on mimi.local: Telegram or Linear in, reviewed PRs out.

The design and PR plan are in [HANDOFF.md](HANDOFF.md). The code lives in `mill/`.

## Install

On mimi, as the `millwright` macOS user: `scripts/setup-wizard.sh` walks through the manual steps and runs `install.sh`, which installs the tools, links the skills and loads the LaunchAgents. Re-running `install.sh` changes nothing.

## Watching an agent

Agents run in tmux as `millwright` on mimi, in sessions named `mill-<task-id>` (`mill-dispatcher` for the dispatcher). From Kirill's account on mimi (e.g. a Rex tab): `sudo -u millwright -i tmux attach -t mill-<task-id>`; from another machine or phone: `ssh -t millwright@mimi.local tmux attach -t mill-<task-id>`.

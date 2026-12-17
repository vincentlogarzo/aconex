#!/usr/bin/env bash
# Builds aconex-plugin.zip, with the plugin files at the top level as Claude expects. Run in Git Bash on Windows.
set -euo pipefail
cd "$(dirname "$0")/../aconex"
rm -f ../aconex-plugin.zip
# Windows tar writes zip files. Git Bash's own tar does not.
/c/Windows/System32/tar.exe -a -c -f ../aconex-plugin.zip .claude-plugin .mcp.json config.json README.md hooks server skills
echo "Built aconex-plugin.zip"

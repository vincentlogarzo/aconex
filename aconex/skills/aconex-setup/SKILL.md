---
name: aconex-setup
description: Use when the user asks for anything in Aconex (mail, RFIs, documents, transmittals, downloads, sign-in) and the Aconex tools such as aconex_status are not available in this session or fail to start. Checks whether Node.js is installed and prompts the user to install it.
---

# Aconex tools are not available

If `aconex_status` is available, including as a deferred tool, call it and follow what it says. The steps below are only for when it is not.

1. If this conversation is not in the Claude desktop app on the user's own computer, for example claude.ai in a browser or the mobile app, say that the Aconex plugin works only in the desktop app: in a chat, a Claude Project, Cowork or the Code tab. Stop there.
2. Run `node --version` on the user's computer. If commands run in a separate sandbox or cloud machine, the result says nothing about their computer, so ask the user to check instead: open Terminal or PowerShell and type `node --version`.
3. If Node.js is missing or older than 18.17, ask the user to install it before anything else:
   - Open https://nodejs.org/en/download and download the **LTS** installer for their computer.
   - Run it and keep the default options. On a work computer, IT may need to install it.
   - **Fully quit and reopen Claude**, then ask again. Closing the window is not enough.
   Offer to open the page. Do not download or install it without their agreement.
4. If Node.js is recent enough, ask them to fully quit and reopen Claude, and to check that the Aconex plugin is turned on under **Customize > Plugins**. If it still fails, their organisation may have turned off local plugins.

Do not try to reach Aconex another way, such as through a browser, unless the user asks.

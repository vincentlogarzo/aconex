# Aconex for Claude

Lets Claude build a project library and timeline from your Aconex mail and documents, show what is waiting on you, and save replies and RFIs to your Aconex Drafts. It cannot send mail, upload documents or change anything else in Aconex.

The plugin holds no company details, logins or secrets. Each person connects it on their own computer.

## What you need

- [Node.js](https://nodejs.org/en/download) 18.17 or later on each computer. Choose the LTS installer. If it is missing or too old, Claude asks the user to install it when they ask for something in Aconex. They then need to fully quit and reopen Claude.
- The Claude desktop app on your own computer: a chat, a Claude Project, Cowork or the Code tab. claude.ai in a browser and the mobile app cannot run the Aconex tools.
- A **Client ID** from Aconex Lobby. Oracle requires one for anything that connects to Aconex. One Client ID serves the whole organisation.

### Getting a Client ID (Aconex Lobby Admin, once)

1. Sign in to [Aconex Lobby](https://constructionandengineering.oraclecloud.com) and open **OAuth Clients > Add**.
2. Enter:
   - **Name**: any name, for example Claude Connector
   - **Resource Application**: Aconex
   - **Type**: Installed Application
   - **Redirect URL**: `http://127.0.0.1:*/oauth2/callback`
   - **Organizations**: your organisation
3. Copy the **Client ID** and give it to your colleagues. This type has no client secret. Oracle asks that it is not shared outside your organisation.

If your company uses its own single sign-on for Lobby, also add this client to the sign-on policy.

## Install

- **Whole team (Team or Enterprise plan)**: an owner uploads the zip in Claude under **Organization settings > Plugins**.
- **One person**: in Claude, open **Customize > Plugins > Add > Upload plugin**.

## Sign in

Ask Claude for anything in Aconex, or say **"Sign in to Aconex"**.

1. The first time, a setup page opens in your browser. Its address starts with `http://127.0.0.1`, which is your own computer. Enter the Client ID and choose its type.
2. The Aconex sign-in page opens. Sign in as usual. Claude never sees your password.

After that, only step 2 is needed. To switch to another Client ID, say "Change my Aconex connection".

**Each person enters the Client ID once on their own computer.** It is never part of the plugin. Send it to colleagues privately, such as in a direct message, and keep it out of shared files and code.

### User-Bound clients

The setup page also accepts a **User-Bound Integration** client and its secret. That type always acts as the one Aconex user bound to it, whoever is using it, so use it only on that person's own computer. Never give the secret to others or type it into Claude.

## Project folders

Claude can use Aconex only inside a project folder. The plugin runs in the Claude desktop app on your own computer: in a chat, a Claude Project, Cowork or the Code tab. It does not run on claude.ai in a browser or in the mobile app.

1. Choose the job folder. Claude keeps the Aconex files in its **Aconex** subfolder. If there is none, Claude suggests making one and asks you first. You can name another place instead. Desktop, Documents and Downloads themselves are not accepted, but a folder inside them is.
2. Give Claude that folder:
   - **Code tab:** choose the job folder when you start a session.
   - **Cowork:** open the project with the job folder attached.
   - **Chat or Claude Project:** connect the job folder to the chat or Project, or tell Claude its full path. In a Project, add a line such as `Aconex folder: C:\Jobs\1805A\Aconex` to the Project instructions, so every new chat in it uses that folder.
3. Ask for something in Aconex. The first time, Claude confirms which Aconex project the folder is for and links them.

Each folder is linked to one Aconex project, so jobs do not get mixed up. A job folder that is already linked keeps working as it is. The link is kept in `aconex-project.json` in the folder. Everything from Aconex is saved beside it:

```
Your Aconex folder/
  aconex-project.json
  acx-data/
    Aconex register.xlsx, timeline.csv, catalogue.jsonl, library.json, README.md
    docs/
    mail/
```
 Without a project folder, only sign-in and the connection check work.

## All projects in one check

One folder can cover all your projects, so a single session or scheduled task checks them all.

1. Start a session in the folder that holds your job folders, or in a new folder.
2. Say **"Set up all my Aconex projects in this folder"**. Claude lists them and asks which to leave out. Each project gets its own subfolder and library.
3. Let the first load finish. It collects about 3 mails a second, so many large projects can take an hour or more. It carries on where it stopped if interrupted.
4. Say **"Check Aconex for all projects every Monday and Wednesday at 7 am"**. Run that task once by hand first, to answer any permission questions.

Each check updates the projects one at a time, reports what changed since the last report, and saves the report in `updates`. If one project fails, the others still run. Files are downloaded only if you say which types, and only new ones, up to 200 MB a project unless you set another limit.

## Project library

The library is a local copy of the project's mail text and document register, with a timeline. It grows each time you update it, and nothing already in it is fetched again. Claude checks it before going to Aconex.

1. Say **"Update the Aconex library"**. The first run on a large project can take 10 minutes or more. It carries on in the background while the session is open, and picks up where it stopped if you close it.
2. Say **"Download the reports and specifications into the library"** to add files. Claude shows how many files and how large before it starts.
3. Update it weekly, or ask Claude to schedule it.

It is saved in the `acx-data` folder inside the project folder:

- `Aconex register.xlsx`: every detail Aconex gives for each document, on separate sheets for current documents, all revisions, mail attachments and mail. It includes the project's own custom fields. Mail numbers open the mail in Aconex.
- `timeline.csv`: every dated event in order. Opens in Excel.
- `catalogue.jsonl`: the index, for other tools to read. `README.md` beside it explains the format.
- `mail` and `docs`: the mail and downloaded files. Each mail is saved two ways, and nothing is converted:
  - `<mail number>.xml`: the mail exactly as Aconex returned it, every detail plus the body as HTML. Its SHA-256 is in `catalogue.jsonl`.
  - `<mail number>.html`: the same mail to open in a browser, with its details on top and the body as Aconex holds it, pictures included.

  Attachments are saved in a `<mail number>` folder, exactly as Aconex holds them. A picture pasted into a mail is either inside its HTML or one of these attachments, and the `.html` shows it in place once downloaded.

The `.html` is laid out by the plugin, so Aconex's own print of the mail may look different. Keep the `.xml` as the source.

Mail collected by version 0.8.4 or earlier, which was saved as `.md` text, is collected once more at the next update and saved as above, and its `.md` is removed. Transmittals those versions left out are checked again, because a pasted screenshot was taken for a signature logo. That update takes longer than usual.

The spreadsheet and timeline are rebuilt at every update. Close them in Excel first, and keep your own notes in another file.

Transmittals that only deliver documents are left out, because the documents are in the register. The spreadsheet still shows which transmittal delivered each revision. A transmittal is kept if it says anything more, asks for a response, or has an attachment that is not in the register.

Mail and documents marked confidential in Aconex are left out, because others may have access to the folder. Everyone who can open the folder can read the rest, so keep it where only the project team has access.

The library collects and organises. It does not read inside downloaded PDFs or judge compliance.

## Reviewed gaps to RFIs

Keep a list of gaps in the project folder and mark the ones you approve. Then say **"Draft RFIs for the gaps I approved"**. Claude checks whether each has already been answered, groups them by company, shows you each draft, and saves the ones you agree to in Aconex Drafts.

## Workflows

Claude can search a project's document review and approval workflows, and save their documents and review files. Reviewing and approving stay in Aconex: Claude cannot change a workflow.

- **"What is waiting on me"** includes the document reviews assigned to you. Ask about one by its workflow number to see its documents.
- **Overdue and in-progress steps** can be listed for the whole project, or for steps assigned to or started by your organisation.
- **Downloads** go to `acx-data/workflows/<workflow number>`. A workflow's documents are found in the document register. If one is in another organisation's register or is confidential, Claude says so: open it from the workflow in Aconex.
- **Review files** that reviewers attached, such as markups and notes, can be downloaded only by the workflow's reviewers.

## Drafts

Claude can save a new mail, a reply or a forward to **Mail > Drafts** in Aconex. Nothing is sent until you open the draft and send it yourself.

- Files cannot be attached by Claude. Add them in Aconex before you send.
- Claude can replace a draft it made from the same folder. That also replaces any edits you made to it in Aconex.

## Use

Ask Claude **"How can I use the Aconex plugin?"** for example prompts you can copy.

Name the Aconex project in your request, for example "For 25025 Tower, ...". If you don't, and the folder is not linked to a project yet, Claude asks which project before doing anything else. In a linked folder, Claude says which project it is using.

- "Update the Aconex library and tell me what changed"
- "Run the Aconex check for all projects"
- "What does the library say about thermal breaks, oldest first?"
- "What is waiting on me in Aconex?" or "...across all my projects?"
- "Show this week's inbox and summarise anything that needs a reply"
- "Show me the whole thread for ABC-RFI-000123 and who still owes an answer"
- "Draft a reply to ABC-RFI-000123 and save it to my Aconex drafts"
- "Who are the architects on this project?"
- "Download the attachments from mail ABC-RFI-000123"
- "Find the latest revision of the door schedule and download it"
- "List every RFI and show which are overdue"
- "Which workflows are overdue?"
- "Download the documents and review notes for WF-000031"


## Good to know

- **Sign-in lasts 7 days** and renews itself when Claude is used. After a week away, sign in again. User-Bound clients have no such limit.
- **Waiting on you** comes from Aconex. Some items may already be answered but not closed out.
- **Links**: mail numbers in Claude's answers, in `catalogue.jsonl`, `timeline.csv` and the spreadsheet open the mail in Aconex, on the Aconex site you sign in to. You still need access to the mail in Aconex. Documents are not linked to Aconex yet, because no document link has been tested. Once downloaded, they link to the file on your computer. The library itself holds only relative paths, so it works for everyone who opens a shared folder, such as one on OneDrive.
- **Scheduled tasks** that use this plugin must run in the project folder, or name its full path in their prompt. They run only while your computer is awake and Claude is open.
- **Saved details** are in `.aconex-connector` in your user folder. On Windows the Client ID and sign-in are encrypted to your Windows account. On a Mac they are files only your account can read. Delete that folder to disconnect this computer.
- **Limits**: 500 MB per file. Aconex allows 5 requests a second across your whole organisation. The plugin makes about 3, so colleagues should schedule their checks at different times.
- **AU2 or high-compliance Aconex** uses different addresses. Change `lobbyUrl` and `apiUrl` in `config.json` to the ones Oracle gives you. This has not been tested.
- Mail and files you ask Claude to read are sent to Claude for processing. Check that your project contracts allow this.

---
name: aconex-help
description: Use when the user asks how to use the Aconex plugin, what it can do, how to get started with it, or for example prompts, for example "how can I use the Aconex plugin", "what can you do in Aconex", "Aconex help", "give me some Aconex prompts".
---

# How to use the Aconex plugin

Answer with the guide below, adapted as follows:

- Keep the prompts exactly as written, in a form the user can copy.
- If the user asked about one task, for example mail or drawings, show only that section and the tip on project names.
- If aconex_status is available and shows a linked project, put its name in place of [project].
- Do not call any other Aconex tool just to answer this question.

---

**Name the Aconex project in your request**, for example "For [project], ...". If you don't, and this folder is not linked to one, Claude asks which project before doing anything else.

**Getting started**

- "Set up Aconex for [project]". Claude signs you in if needed, asks where to keep the files (the job folder's Aconex subfolder suits most jobs) and links the folder to the project.
- "Update the Aconex library for [project]". This makes a local copy of the mail and document register, plus an Excel register and a timeline.

**Mail and RFIs**

- "Show this week's inbox for [project] and summarise anything that needs a reply"
- "List every RFI on [project] and show which are overdue"
- "Show me the whole thread for ABC-RFI-000123 and who still owes an answer"
- "Download the attachments from mail ABC-RFI-000123"

**Documents and drawings**

- "Find the latest revision of the door schedule on [project] and download it"
- "Download the reports and specifications for [project] into the library"
- "What does the [project] library say about thermal breaks, oldest first?"

**What needs you**

- "What is waiting on me in Aconex for [project]?" This covers mail responses due, mail waiting for your approval and document reviews assigned to you.
- "What is waiting on me across all my projects?"
- "What changed on [project] since the last report?"

**Workflows: reviews and approvals**

- "Which workflows on [project] are overdue?"
- "Show the workflows on [project] assigned to my organisation that are in progress"
- "Show workflow WF-000031 on [project]"
- "Download the documents and review notes for WF-000031"

**People**

- "Who are the architects on [project]?"

**Drafts**

- "Draft a reply to ABC-RFI-000123 and save it to my Aconex drafts"
- "Draft RFIs for the gaps I approved"

**All your projects**

- "Set up all my Aconex projects in this folder"
- "Check Aconex for all projects every Monday and Wednesday at 7 am"

**Good to know**

- Claude cannot send mail, approve, review or upload anything in Aconex. Drafts wait in **Mail > Drafts** for you to check and send.
- Files are saved in the project's Aconex folder on your computer. Mail and documents marked confidential are left out.
- Mail numbers in Claude's answers are links: click one to open that mail in Aconex. Documents are not linked to Aconex yet. Once downloaded, they link to the copy on your computer.
- Sign-in lasts 7 days and renews itself when you use Claude.

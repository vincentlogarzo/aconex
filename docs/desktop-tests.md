# Desktop tests

Checks to run by hand in the Claude desktop app with a real Aconex project, before a release.

## 12. Mail and document references are clickable

**Where:** a chat in the Project for a real job, with its folder linked.

    What mail is waiting on me or my team? Link each item.

**Pass:**
- Every mail number in the answer is a link.
- Clicking one opens that mail in Aconex, even with a different project selected in Aconex beforehand.
- `catalogue.jsonl` mail records and the register's Mail sheet have the same links.
- Documents are linked only once a document format is verified. Until then they show the number and, if downloaded, a link to the local file.

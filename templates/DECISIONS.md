# {{module}}: decisions of {{run_id}}

<!--
One file per run per module: docs/<module>/decisions/<run-id>.md, named after the run id (not the ticket: one ticket
can have several runs). A run that is resumed or re-run rewrites only this file. Parallel runs write different files,
so they never conflict.

Ids are <run-id>/D-1, <run-id>/D-2, ... numbered inside this file. The older decisions (D-001 and up) stay in the
module's DECISIONS.md, which is frozen: nothing edits it again, not even a Status change.

No Status line. A decision is superseded when a later decision says "- Supersedes: <its id>". To replace an older
decision, write a new entry here with "- Supersedes:" (one id or several, separated by commas) and leave the old entry
as it is. Leave the Supersedes line out when the decision replaces nothing. Format:

## {{run_id}}/D-1 — <title>
- Date: YYYY-MM-DD · Ticket: <id or none>
- Supersedes: D-003, <run-id>/D-2
- Decision: what was decided
- Why: the reason
- Design: designs/{{run_id}}.md
-->

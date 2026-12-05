### Fixed

- When a Builder exits early, Marion Agent now stops every process that it left behind, and the next
  run starts a new session. An unfinished subagent can no longer keep running or run again and use
  more of your quota.
- Claude Code errors now say what is wrong. A Claude Code that Marion Agent cannot start is a PATH
  or install problem, an account or organization limit is not a sign-in problem, and only a real
  sign-in problem asks you to run `claude auth login`. An earlier session that the signed-in account
  cannot open now starts a new session on the next run.
- Work Card meters now keep three values apart: the run total with its cache reads, the active
  context now, and the 5-hour limit. The 5-hour meter shows the share that this run used, or it is
  marked as the account window for all work. A finished card no longer shows the live account value.
- After a chat used its one automatic compaction, the context meter no longer shows the automatic
  compaction mark. It says that the chat does not compact again by itself, and Compact now stays.
- A bot shows as working in the sidebar while its Builder runs after its own turn ended.
- On a Work Card, a click on the provider logo or the bot avatar now opens the Trace, the same as the
  Trace button. A share of a usage limit is now labelled "run share", not "run total".

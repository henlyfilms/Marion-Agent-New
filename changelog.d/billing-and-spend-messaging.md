### Fixed

- Try a message from a phone app again when it cannot reach the bot. After the last try, the sender is
  told. Before, the message was lost.
- Read a new mail that arrives while another one is read. Before, it waited for the next mail.
- Continue when the Messages app locks its database for a moment.
- Start no answer when somebody sends a reaction in iMessage.
- Connect to Slack and mail again when the connection stops without a signal.
- Run one connection for each messaging app after quick restarts. Before, two could answer the same
  message.
- Search all messages of a channel. Before, only the newest 400 were added at one time and the
  others could be missed.
- Keep the plan limit of a mission correct when the account or provider changes.
- End a workflow step that waited for an approval when Marion Agent was closed. Before, the run stayed
  open and could not be approved.
- Show the name of the mail sign-in server in the log. Before, it was hidden as if it were a password.

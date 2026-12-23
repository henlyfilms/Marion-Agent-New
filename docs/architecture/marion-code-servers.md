# Marion Code on another computer

A Marion Code chat can run on another computer, called a server. The Mac then only shows the chat. The
first server is a Windows laptop with Ubuntu in WSL2; to Marion Agent it is a Linux computer with SSH.

## Parts

| Part | Place | Work |
| --- | --- | --- |
| Marion Code server on the Mac | `marion-code/apps/server` | Installs and starts the other server, holds the SSH tunnel |
| Marion Code server on the server | `~/.marion-server/versions/<id>` | Runs the chats, the provider CLIs and the terminals |
| Window | `marion-code/apps/web` | Connects to both servers and shows their chats in one list |

The window does not open SSH itself. It asks the server on the Mac through `SshEnvironmentGateway`, which
has three operations: `provision`, `prepare` and `disconnect`.

## Install and start

1. Read the system and the processor of the server. Only Linux with glibc, on x64 or arm64, is supported.
2. Send the bundle when the server does not have this version. The JavaScript is the same on each system,
   so the app ships only the packages that differ (about 12 MB compressed for each Linux processor).
   The voice packages stay out: dictation runs on the Mac.
3. Unpack into a new folder, check it, then point `current` at it. An interrupted copy never becomes
   `current`.
4. Run it as the systemd user service `marion-server`, on loopback only. `loginctl enable-linger` keeps it
   running when nobody is logged in, so work continues while the Mac is closed.
5. `SshEnvironmentManager` finds the running server through its runtime record, opens the tunnel and gets a
   pairing token. It never replaces a server that it did not start.

A new version is installed only when no chat works on that server. Until then the old one keeps running.

## Safety

- The server listens on `127.0.0.1`. The only way in is SSH, or a device that the owner paired.
- Marion Agent uses the SSH keys and the host keys of the owner. It never turns off the host key check and
  never saves a password.
- Sign-ins do not move. The owner signs in to Claude and ChatGPT on the server one time.
- A chat lives on one computer at a time. After a move, the copy on the other computer is a safety copy that
  opens only with a button.

## When the server does not answer

The chat waits and says so. New messages stay in the queue on the Mac and go out in order when the server
answers. Marion Agent never starts the same message on two computers.

## Steps that need a Mac

Setting, with a warning for the second value:

- **Ask the Mac or wait** (default): the step runs on the Mac when it is open, and waits when it is not.
- **Do without**: the agent gets the answer that this tool is not available.

### Fixed

- Marion Code starts again in the installed app. Before, it stopped at "Marion Code could not start"
  because a part that it needs was missing from the app.
- When Marion Code cannot start, the error now shows the real cause, not a line of program trace.
- Copy buttons and voice input work inside Marion Code. Before, the app refused clipboard and
  microphone access to Marion Code.
- Links that Marion Code opens in a new window, such as "Install" and "Open link" in its notices,
  now open in your browser. Before, nothing happened.
- If Marion Code does not finish loading, it shows a Restart button after 30 seconds. Before, it
  could show "Starting Marion Code…" with no way out.
- Marion Code no longer keeps old sign-in cookies from each start. Many starts could make it stop
  loading.
- Marion Code projects without a folder now start in your home folder, not inside the app.
- Restart now stops a Marion Code server that does not quit, so two servers never run at once.
- Opening Settings in Simple mode now closes Marion Code, so Settings is not hidden behind it.
- The Simple sidebar no longer keeps empty space for the Marion Code button where it is hidden.

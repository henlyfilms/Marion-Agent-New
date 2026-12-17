### Added

- **Teach a task** now records all the tabs of the task, the selects, the checkboxes, the scrolls
  and the keys. The bar shows the step count, Pause and Undo last step.
- After you stop, a sheet shows the steps in plain words. You can name the inputs, mark an input as
  secret, delete a step, choose the agent and save.
- A saved task becomes a workflow and a skill. The workflow does the steps again with no model
  call. When a button moved, the agent does that one step, and you can save the new place.
- A run shows a form for the inputs, the progress of each step and the result. A step that sends,
  buys or deletes still asks you first.
- You can also teach a task on the Linux computer of an agent while you have control.
- You can teach a task in Mac apps. A small helper sees which control you press, in which app and
  window, and that you typed in a field. It never keeps what you type, and it does not record
  Marion Agent or password managers. It needs the Accessibility access of Computer Use, and
  Computer Use must be on for the agent. Going back to Marion Agent to press Pause or Stop adds no
  step.
- A task in Mac apps runs through Computer Use, on the same path as the other actions of an
  agent. Each key goes to the app and window of the recording. When the window is
  not clear, or a field already has text, the agent does that one step. A press with no answer is
  never sent again.
- The review sheet has "Ask me before this step" for each press and key.

### Changed

- A recording never keeps what you type. Passwords, codes and card numbers are secret, and you
  type them at each run.
- A run now checks that each control has the same name as in the recording. A control with another
  name is never pressed: the agent does that one step.
- A run asks you first before a button that submits a form, a control with no name, an Enter that
  submits, and a label in another language that sends, pays or deletes.
- On the Linux computer, a run checks the window and a small picture hash before each click, and it
  asks you before each step unless you turn that off in the sheet.
- A character typed with Option, or with AltGr, counts as typing and is never kept. In a field,
  Option+Backspace, Command+Backspace and Option+arrow keys are part of the typing, and F1 to F12
  are recorded as keys.
- Arrow keys, shortcuts and other named keys are now recorded. A key that cannot be repeated shows
  in the bar and the sheet, and you cannot save until you delete it.

### Added

- Add a light and dark mode button. In Simple mode it is next to your name at the bottom left. In
  Advanced mode it is above Settings in the left rail. Click it to switch between light and dark;
  the app fades smoothly to the new colors. If you used Soft, the next switch back to light goes to
  Soft again. Right-click the button to open the theme settings.
- Show a "Hidden" folder at the bottom of the Simple sidebar. Open it to see hidden bots and click
  Restore to show a bot again. A hidden bot that waits for your answer stays in the list.

### Fixed

- Show the last message and its time for every bot in the Simple sidebar. Before, bots that you did
  not open since launch showed "No messages yet".
- Sort "Recent" the same way in Simple and Advanced mode. Rows do not move under the pointer while
  you drag.
- When you hide the open bot, open the next visible bot. A hidden bot no longer opens at launch.
- Show a message when the Simple sidebar cannot save a folder or order change, and put the order
  back. The sort changes to Manual only after the new order is saved.
- Keep the right order when you drag two bots quickly one after the other.
- Do not let an older sidebar update replace a newer one.
- Make the expand button of the Simple sidebar always work on a narrow window.
- Move the selection highlight to channel rows in the Simple sidebar.
- Close the Linux computer view when you switch to another bot, so you never see or change the
  first bot's computer. The view stops loading screen images while it is hidden or covered.
- Show the full role of pinned bots in Advanced mode on up to two lines. Before, roles such as
  "Research partner" were cut off.
- Show the full role of each bot in the Simple sidebar list. A long role moves to its own line
  under the name, so the name and time stay readable.
- Show "Marion Agent" in full at the top of the Simple sidebar, also on a narrow window.
- Remove the empty space above the "Hidden" folder in the Simple sidebar.
- Show your full name at the bottom of the Simple sidebar at its narrowest width.
- Keep the outline of the open side-panel tab clear of the panel edge.
- Make the sidebar shortcut (Command-B) in Simple mode work the same as the sidebar button, also
  on a narrow window.
- Two quick clicks on the light and dark button now go back to the first theme, and both fade.
- Keep your custom color theme when you switch between light and dark with the button.
- Remove the second "New folder" item from the Simple sort menu. Use the + menu to make a folder.
- A Builder run that moves to another provider after a usage limit now always uses the fixed
  backup models at Medium effort: Codex, then Gemini 4 Neon, then Claude Sonnet 5.5.
- New bot setup no longer picks a provider that you hid in Settings.
- A file that is still uploading stays in your message box when another window changes the draft.
- The Linux computer view keeps updating when a tooltip is over it.
- Show the full role of each bot in the Advanced sidebar list too. A long role moves to its own
  line under the name.
- The model list no longer jumps to half width for a moment when you switch providers.
- In Simple mode, when the side panel is open on a narrow window, the sidebar becomes the slim
  avatar column so the chat keeps enough room.
